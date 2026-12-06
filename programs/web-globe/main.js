/**
 * main.js - The website's background globe: a page of its own on PRISM's API, as Hello world, that the website
 * (prism_web) shows full-window behind its pages (Kaveh 2026-11-30: "use PRISM API itself for the website background
 * ... a very lightweight version that would switch between various layers with spherical projection, depending the
 * elements we hover on the site's web pages"; his choices "Own page in a frame", "Six cards first").
 *   At the start: GEBCO's terrain at its coarse levels, NASA's Blue Marble on its land and PRISM's HD coastlines (his
 *   trial: their z3 tiles, 37 MB); a card's layers at its first hover, light copies where the app's are heavy (not yet
 *   UU-P07's). C1 cuts the globe as a watermelon, the mantle in its cut faces turned to the camera (below, melon.js).
 *   C2 draws the Mediterranean's currents live beside its card, the camera diving into them and back out (below,
 *   currents.js). C3 plays the app's marine litter drift beside its card, the year round after round, its accumulation
 *   map building up (below). C4 shows Pelagia noctiluca's records beside its card, the app's pinned dialog hopping from
 *   record to record, and MetaCube's Venn flower turning in a small window (below, venn.js). C5 plays the app's
 *   JellyWatch drift beside its card with the currents' arrows, as C3's; C6 the tsunamis of the Mediterranean and the
 *   Black Sea, their waves running from the faults to the coasts (below).
 *   It turns on itself from the start; a drag turns it under the camera, its own turn held until 2 s after; no zoom
 *   (his "Forget the zoom for now"): the wheel stays the page's.
 *   Always moving (its turn, its band of mesh, its relief's pulse, its coastline's colours): drawn 30 times a second,
 *   not at the screen's rate, its animations (a card's turn, the fades, a drag's spin) 60 at most; its terrain's
 *   nodes chosen 4 times a second (each frame's choice took a third of the site's thread: the frame is the site's
 *   origin, one thread); no multisampling (faint behind the site: 2 ms a frame saved); the pointer passing over it
 *   does not wake PRISM's render loop.
 * The site's messages (same origin):
 *   {prismGlobe: 'show', key, card}  a card's layers ('c1' ... 'c6'), the globe turning to their region (a card
 *                               without layers: the relief, held still); null: the relief, turning on its own 2 s
 *                               after; `card` the card's box in the frame (CSS pixels): C2's, C3's and C4's sea
 *                               beside it
 *   {prismGlobe: 'look', look}  'dimmed' | 'lines' | 'both' (the prototype's three looks)
 * Its own: {prismGlobe: 'ready'} once the terrain is in.
 * On a touch screen the site asks ?light (phones and tablets: weaker GPUs, slower starts and networks): the same look,
 * lighter: level-3 heights held (the terrain's 32 roots, ~3.5 MB compressed, not level 4's 16 MB; on Auto a phone's
 * small globe fetched level 5-6 tiles near its middle, ~29 MB, its seafloor grainy: Auto's mesh point-samples its
 * data), a band of mesh at a phone's pixels, the light coastlines (data/CoastlinesHD/light, tools/coastline_light.mjs:
 * the z3 world simplified for a small globe, 0.45 MB compressed, not 9), at most 1.5 pixels a page pixel, 20 frames a
 * second on its own, 30 at most, its nodes chosen twice a second; no card layers (a finger hovers nothing). ?dpr= and
 * ?level= try others.
 *
 * @license MIT
 */
import * as THREE from 'three';
import { createApp, linkViewport } from '../../src/app/App.js';
import { bundledDataset } from '../../src/app/BundledData.js';
import { GlobeViewport } from '../../src/app/GlobeViewport.js';
import { PRISM } from '../../src/app/Prism.js';
import { createScene } from '../../src/app/SceneFactory.js';
import { ViewportManager } from '../../src/app/ViewportManager.js';
import { DatasetEvents } from '../../src/project/Dataset.js';
import { drapeAtlasFor } from '../../src/rendering/DrapeAtlas.js';
import { DEMEngine } from '../../src/rendering/renderers/DEMEngine.js';
import { featureTooltipHTML } from '../../src/ui/providers/GeoTectonicTooltipProvider.js';
import { dataUrl, readDataHome } from '../../src/utils/appUrls.js';
import { GLOBE_R, lonLatToSphere } from '../../src/utils/CoordinateTransforms.js';
import { eventBus } from '../../src/utils/EventBus.js';
import { DEFAULT_VOLUME_GRADIENT, parseGradientCss, rampColour } from '../../src/utils/gradientRamp.js';
import { currentsAt, MED, ROUND_MS as CURRENTS_ROUND_MS } from './currents.js';
import { keptBox, melonAt, OPENING_MS, ROUND_MS, startRun, toWhole } from './melon.js';
import { VennTarget, vennQuad } from './venn.js';
// C6's waves (wave-fans) and the tsunami's other types, as prism-app registers them
import '../../src/modules/tsunami/index.js';

const DEG = Math.PI / 180;
const FOV = 30; // degrees: a narrow lens, little perspective
const GLOBE_SHARE = 0.92; // the globe's diameter, of the window's height
const DISTANCE = 1 / Math.sin(Math.atan(GLOBE_SHARE * Math.tan((FOV / 2) * DEG)));
// GEBCO's last level drawn, never finer (Kaveh 2026-11-30, the relief sharper: "increase just the displacement
// sharpness"; his choice "Finer heights, NASA kept": was 3, the mesh already a point per level-3 height there; the
// prototype reads ?level=)
const PARAMS = new URLSearchParams(location.search);
// A touch screen's lighter globe (the site's ?light; the header)
const LIGHT = PARAMS.has('light');
const TERRAIN_LEVEL = Number(PARAMS.get('level') ?? (LIGHT ? 3 : 4));
// The GPU atlases this page needs: a few tiles, not the app's 1.6 GB of heights and 512 MB of draped tiles. The
// terrain's room (64 MB): its 32 level-3 roots, the level-4 tiles of the face in view and their order's margin (it
// asks for three quarters at most: with 64 or 160 the quadtree lowered its samples a pixel to fit, its mesh and the
// drape fell coarser than at level 3)
const TERRAIN_SLOTS = 256;
// NASA's Blue Marble held at the level it was drawn at with level-3 heights (his "keep NASA as it was in terms of zoom
// level"): PRISM ties a draped picture's level to the terrain's mesh, finer with level-4 heights. The HD coastline
// likewise, at its level 3 over the whole globe (with the finer mesh it took z4 and z5 tiles: 114 MB, not 37)
const NASA_LEVEL = 3;
const DRAPE_SLOTS = 64;
const EXAGGERATION = 12; // above sea level
const TURN_MS = 1600; // the globe turning to a card's region
const PACE_MS = 100; // a drag's pace: its moves over the last 100 ms
const SPIN_MS = 900; // the inertia's pace falls by e every 0.9 s
const SPIN_STOP = 0.002; // degrees a millisecond (2° a second): the globe stops
const SPIN_MAX = 0.6; // degrees a millisecond at most
// NASA's Blue Marble draped on GEBCO's terrain, on land only: GEBCO's bathymetry colours at sea (as the C1 mosaic)
const BLUE_MARBLE = 'NASA BlueMarble Shaded Relief + Bathymetry';
const FADE_MS = 700; // a card's layers fading in
// Where the globe starts: facing the equator at the Mediterranean's longitude (Kaveh 2026-11-30, "Make the camera face
// the equator on the globe instead of looking from a higher standpoint"; was 36°N)
const HOME = [18, 0];
const LEVEL_MS = 1200; // turning on its own, back to the equator: the latitude left falls by e every 1.2 s
// The HD coastlines in Rainbow PRISM, the volumes' ramp (colorRamps.js), instead of PRISM's white (Kaveh 2026-11-30,
// "add Coastline HD and instead painting it in white like in PRISM, put a slow color cycling Rainbow PRISM color"; "I
// need the color cycling 4 times faster"; "the full ramp to color cycle on the globe instead of a single ramp color for
// all the coastlines ... 2 or 3 times the full ramp over the globe's coastlines"): the whole ramp laid along the coasts
// by longitude, drifting east, each coast blue to red and back every 15 s, by the clock (the next page goes on from
// the same colours)
const COAST = 'web-coast';
// Full ramps round the globe, mirrored (blue → red → blue: no seam, so an even count): about two on the side in view
const REPEATS = 4;
const RAINBOW = parseGradientCss(DEFAULT_VOLUME_GRADIENT).map((s) => ({
    position: s.position / 100,
    color: `#${new THREE.Color(s.color).getHexString()}`,
}));
const CYCLE_MS = 15000;
// Everything that moves on its own steps 30 times a second (the screen's rate would be up to 300 frames on a fast
// screen), for everyone (his choice "Cycle for everyone")
const AMBIENT_FPS = LIGHT ? 20 : 30;
// Its animations' frames at most (a card's turn, the fades, a drag's spin), whatever the screen's rate
const MAX_FPS = LIGHT ? 30 : 60;
// Its terrain's nodes chosen at most this often (ms) while it turns: 1.5° of its turn, the limbs whole
const CHOOSE_MS = LIGHT ? 500 : 250;
// The globe turning on itself (Kaveh 2026-11-30, "The globe should rotate on itself at page load. When the user grab
// it, it stops rotating and follow user rotations, but when the user releases it, the globe start rotating again after
// 2 secondes without any mouse button pressed"): about its axis, eastward as the Earth; held while grabbed or while a
// card shows its layers, again 2 s after, easing in
const ROTATION_DEG_S = 6; // a turn a minute
const RESUME_MS = 2000;
const EASE_IN_MS = 1500;
// The depth exaggeration's pulse (Kaveh 2026-11-30, "the depth exaggeration oscillate between 40x and 100x, in as
// well a 5 seconds long ping-pong"): 40x to 100x and back every 5 s, by the clock; above sea level EXAGGERATION stays
const PULSE_MS = 5000;
const PULSE_MIN = 40;
const PULSE_MAX = 100;
// A band of light across the globe (Kaveh 2026-11-30, "a 1/3 of the globe wide animated diagonal band from upper-right
// to lower-left, "shedding some light" on the topology of the globe by showing inside this band with progrssively
// transparent soft edges, the mesh version of the globe. The band animation should do a ping-pong from one to the
// other side of the globe, looped ping-pong of 5 seconds"; then "the revealed quad mesh inn the band to be 2x coarse
// ... colored with the coastlines color-cycled ramp ... overlayed on the rendered version, instead of replacing it";
// "I meant tinier ... put the to 0.7° precision"; "Finally, use 0.3° quads"): inside it the terrain's mesh is laid
// over the terrain as rendered, in the coastlines' drifting ramp. The mesh in 0.3° quads (about 2 px here), raised by
// GEBCO's level-3 heights as the terrain is (the terrain's own wireframe splits finer than the screen's pixels at this
// size, as solid as the relief)
const BAND_MS = 10000; // across and back (his "2x slower": was 5 s)
const BAND_SHARE = 1 / 3; // its width, of the globe's diameter
const BAND_CORE = 0.35; // of its half-width fully lit, the rest fading out
const BAND_FADE_MS = 600; // shown, hidden (a card's layers shown, the Lines look)
// Round the globe (0.3° a quad: 1.7 px on a computer's globe); half as many from pole to pole. A touch screen's lighter
// globe, about 380 px wide: 450 (0.8°, about the same pixels; 1200 drew 2.6 M vertices a frame there, finer than its pixels)
const MESH_CELLS = LIGHT ? 450 : 1200;
const MESH_LEVEL = 3; // the heights' level (the terrain's roots, always held)
const MESH_ALPHA = 0.9;
// C1's watermelon (Kaveh 2026-12-02, "For the C1 card, you could, while hovering it, play with the geographic clipping
// animations, and cut our "watermelon" on various axis (lat/long)"; 2026-12-03, "keep the cross-section angles always
// in the camera's view and follow this sequence"): its rounds in melon.js, his words there
const WHOLE = Object.freeze({ west: -180, east: 180, south: -90, north: 90 });
const MELON_CLOSE_MS = 700; // C1 left: the cut closes, then UU-P07 hides
// Drawn after the terrain (1), before the depth clear (2): the sea-level mask, then UU-P07
const MELON_ORDER = { mask: 1.3, volume: 1.6 };
// C2's currents (Kaveh 2026-12-03, "put the Med a bit on the west, so the card itself does not hide the Med, put the
// currents live, and try to zoom in and out of those currents"): their dives in currents.js, his words there
const PIN_UP = 0; // the pin above the globe's middle, of its radius on screen
// The smoke's dots about this many pixels across, at rest and nearest
const DOT_PX = { rest: 2.5, near: 5 };
const CURRENTS_CLOSE_MS = 800; // C2 left: the camera back to rest
// The relief while C2 shows, as in his picture of the currents (GEBCO_2026 at 31 %): the streamlines bright over it.
// The site shows the frame at 0.53 while a card shows: 0.6 here, about his 31 % there
const C2_RELIEF = 0.6;
// The smoke's particles: the app's 20,000 cost about 30 ms a frame on a fast laptop (their trails, 20 points each,
// laid again every frame); a quarter of them, about 7 ms
const SMOKE_COUNT = 5000;
// C3's litter (Kaveh 2026-12-03, "place it spherically projected for the C3 card of the hero and examples web pages"):
// the app's drift (Examples > C3, Marine Litter Drift 2025) in its light copy (data/WebGlobe/litter.zarr, every 6th
// parcel: tools/web_globe_data.mjs, 0.84 MB at the first hover), the Mediterranean beside the card as C2's, the camera
// nearer (the sea about two thirds of the window's width, the globe's rim curving away round it), the year round after
// round, held a moment at its end: where the litter gathered (a drift card: below, C3 and C5)
const LITTER_EVERY = 6;
const LITTER_RELIEF = 0.6; // the relief while C3 shows, as C2's: the map's colours bright over it
const LITTER = Object.freeze({
    // The sea's spot under the pin, east of C2's middle, and the pin nearer the globe's western rim than C2's: the card
    // leaves the Levant, among the hotspots, in view
    spot: Object.freeze({ lon: 20, lat: 36.5 }),
    pinShare: 0.42, // of the way from the rim to the card
    view: { near: 0.55, overhead: 0.45 }, // of the camera's way to the sea under the pin (C2's placeCamera)
    easeMs: 1500, // the camera's way in
    closeMs: 800, // C3 left: the camera back to rest
    playMs: 30000, // the year
    holdMs: 5000, // held at its end
    // The parcels as the app draws them, smaller (a frame at 0.53 over the site)
    look: { point: 5, dead: 2, trailHours: 48, trailWidth: 1.5, map: 1 },
});
// C5's jellyfish (Kaveh 2026-12-04, "C5: touche juste le globe avec zoom habituel sur la med / black sea et tu montres
// les flèches des courants et la sim jellys"): the app's JellyWatch run (Examples > C5, Dr. C. Barrier's summer 2013,
// released from the 9 source zones) in its light copy (data/WebGlobe/jellywatch.zarr: every 3rd jellyfish, a record
// every 6 h; its currents averaged to 2/3°: tools/web_globe_data.mjs, 1.2 MB at the first hover, the currents
// compressed on the way out), the currents' arrows on (the app's Timeline > Currents); the Mediterranean and the Black
// Sea beside the card, the camera nearer as for C3 and C4, its 90 days round after round
const JELLY_RELIEF = 0.6;
const JELLY = Object.freeze({
    spot: Object.freeze({ lon: 18, lat: 39.5 }),
    // From Gibraltar to the Black Sea's eastern shore, beside the card: its part 0.3 from the end away from the card
    // under the pin (a card in the middle column hid the Aegean, the Levant and the Black Sea)
    region: Object.freeze({ west: -6, east: 42, lead: 0.3 }),
    pinShare: 0.45,
    view: { near: 0.45, overhead: 0.4 },
    easeMs: 1500,
    closeMs: 800,
    playMs: 30000, // its 90 days
    holdMs: 4000,
    // The jellyfish as the app draws them (11 px, trails of 86 h, 5 px wide), smaller; the dead as crosses
    look: { point: 5, dead: 4, trailHours: 48, trailWidth: 1.5, currents: true },
});
// C6's tsunamis (Kaveh 2026-12-04, "C6 : même principe sur le globe. Comme d'habitude, focus plutôt sur la Med et
// Black sea pour le globe et l'image de la card"): the Mediterranean and the Black Sea beside the card as C5's, the
// camera nearer; nothing to play, the waves' fronts running on their own (their light copy: data/WebGlobe/
// tsunami-waves.json, the region's 13 waves, 0.25 MB at the first hover with the app's faults and flood tiles)
const TSUNAMI = Object.freeze({
    spot: Object.freeze({ lon: 18, lat: 39.5 }),
    region: Object.freeze({ west: -6, east: 42, lead: 0.3 }),
    pinShare: 0.45,
    view: { near: 0.45, overhead: 0.4 },
    easeMs: 1500,
    closeMs: 800,
});
// C4's jellyfish and Venn flower (Kaveh 2026-12-04, "the globe should show small render target with slowly rotating
// Venn diagram (3/4 top views), as well as the pelagica info dialog, and the pelagica observations ... Not a problem if
// the diagram and pelagica are not related ... The idea is to stay playful and not too science verified"): Pelagia
// noctiluca's records as MetaCube's Geo markers draw them (OBIS orange, GBIF pink; light copies in data/WebGlobe, a
// record per 0.1°), the Mediterranean beside the card as C2's and C3's, the camera eased nearer as C3's; the app's
// pinned dialog hopping from record to record, west to east; MetaCube's view in a small window, the Legionella Venn
// flower of his picture turning in its render target (venn.js)
const PELAGIA_SPOT = Object.freeze({ lon: 17, lat: 38.5 });
const PELAGIA_PIN_SHARE = 0.5;
const PELAGIA_VIEW = { near: 0.45, overhead: 0.4 }; // of the camera's way to the sea under the pin (aimCamera)
const PELAGIA_EASE_MS = 1500;
const PELAGIA_CLOSE_MS = 800; // C4 left: the camera back to rest
const PELAGIA_RELIEF = 0.75;
const PELAGIA_COLOURS = { obis: '#ff9100', gbif: '#ff4081' }; // MetaCube's (mc-geo-markers.js)
const PELAGIA_POINT_PX = 5;
// The records' sea, kept clear of the dialog where it can be
const PELAGIA_SEA = Object.freeze({ west: -6, east: 36, south: 30, north: 46 });
const HOP_MS = 6500; // each record's dialog
const HOP_FADE_MS = 400;
const DIALOG_DELAY_MS = 500; // the first dialog after the window
const POP_MS = 450; // the window and its flower popping in
const LEAVE_MS = 300; // C4 left: all fading out
// The window: its view (the render target, CSS pixels), its bar above as the app's MetaCube view's
const VENN_VIEW = { width: 300, height: 250, bar: 26 };
const MARGIN_PX = 18;

/** A dataset entry of the page's own (the saved-project format: DatasetEntries.js); `more`: the source's other parts */
const entry = (id, name, type, dataSource, dataMetadata = {}, opacity = 1, more = {}) => ({
    id,
    name,
    type,
    source: { dataSource, dataMetadata, ...more },
    state: { visible: true, opacity },
});

/**
 * What each card of the site brings: where the globe turns, what it loads (once), whether the terrain stays, whether
 * it cuts the globe (the watermelon)
 */
const CARDS = {
    // C1 Marine Geosciences: UU-P07, the mantle from 5 to 2,815 km all round the Earth, under the relief, shown where
    // the watermelon's cuts take the relief away (the app's file: 30 MB at the first hover)
    c1: { centre: [30, 15], bundle: { key: 'uup07' }, opacity: 1, melon: true },
    // C2 Physics & Climate of the Ocean: the app's "MEDSEA Currents Hi-Res (Feb 15 2025)" at its surface (its light
    // copy: data/WebGlobe, tools/web_globe_data.mjs, 1.1 MB compressed at the first hover), drawn as the app draws
    // it (smoke, its trails); the globe turned to put the sea beside the card (its region: currents.js)
    c2: {
        currents: true,
        relief: C2_RELIEF,
        entries: [
            entry(
                'web-medsea-currents',
                'MEDSEA Currents Hi-Res (Feb 15 2025)',
                'vector-field',
                { type: 'grid-files', format: 'currents', files: ['data/WebGlobe/medsea-currents.json'] },
                {},
                1,
                {
                    s111Metadata: {
                        display: { arrows: false, flow: 'smoke', smoke: { count: SMOKE_COUNT, trailPct: 1000 } },
                    },
                }
            ),
        ],
    },
    // C3 Marine Biogeochemistry: the marine litter drift of 2025 (the app's Examples > C3), its parcels and their
    // accumulation map as the app draws them; each parcel of the copy carries LITTER_EVERY of the app's (1.78 t each)
    c3: {
        drift: LITTER,
        relief: LITTER_RELIEF,
        entries: [
            entry(
                'web-litter',
                'Floating litter, 2025',
                'particles',
                { type: 'zarr', zarrFormat: 2, path: 'data/WebGlobe/litter.zarr' },
                {},
                1,
                {
                    particleMetadata: {
                        species: 'Floating litter',
                        individual: 'parcel',
                        colorBy: { name: 'age', label: 'Days adrift', unit: 'days', min: 0, max: 120 },
                        gradientStops: [
                            { position: 0, color: '#a5f0ff' },
                            { position: 0.4, color: '#29b6f6' },
                            { position: 1, color: '#1446a0' },
                        ],
                        deadWhen: { name: 'alive', equals: 0 },
                        deadLabel: 'Beached',
                        density: {
                            label: 'Litter',
                            unit: 'kg per km²',
                            box: { west: -6, east: 36.291668, south: 30.1875, north: 45.979168 },
                            cellDeg: 1 / 12,
                            // Fewer parcels, a smaller sea behind the site's page: spread wider (25 km, the app's
                            // 10), the coasts where the litter gathers glowing as bands; a lone parcel still clear
                            sigmaKm: 25,
                            kgPerParticle: 1778.3 * LITTER_EVERY,
                            min: 5,
                            max: 100,
                        },
                    },
                }
            ),
        ],
    },
    // C4 Marine Microbiology & Biotechnology: MetaCube's Pelagia noctiluca records (its Geo markers' rows) beside the
    // card, its dialog and the Venn flower's window (below)
    c4: {
        pelagia: true,
        relief: PELAGIA_RELIEF,
        entries: ['obis', 'gbif'].map((source) => {
            const e = entry(
                `web-pelagia-${source}`,
                `Pelagia noctiluca — ${source.toUpperCase()} records`,
                'vector-features',
                { type: 'geojson', path: `data/WebGlobe/pelagia-${source}.geojson` },
                { pointSize: PELAGIA_POINT_PX }
            );
            // Its colour: the Color control's value (visualization.layerColor)
            e.state.layer_color = PELAGIA_COLOURS[source];
            return e;
        }),
    },
    // C5 Living Resources: JellyWatch's virtual jellyfish drifting through summer 2013 and the currents that moved them
    // (the app's Examples > C5), coloured by their survival as the app colours them
    c5: {
        drift: JELLY,
        relief: JELLY_RELIEF,
        entries: [
            entry(
                'web-jellywatch',
                'Pelagia noctiluca, summer 2013 (source zones)',
                'particles',
                { type: 'zarr', zarrFormat: 2, path: 'data/WebGlobe/jellywatch.zarr' },
                {},
                1,
                {
                    particleMetadata: {
                        species: 'Pelagia noctiluca',
                        individual: 'virtual jellyfish',
                        colorBy: { name: 'survival', label: 'Survival', unit: '%', min: 0, max: 100 },
                        gradientStops: [
                            { position: 0, color: '#d32f2f' },
                            { position: 0.5, color: '#ffb300' },
                            { position: 1, color: '#e040fb' },
                        ],
                        currents: { path: 'data/WebGlobe/jellywatch-currents.json', label: 'Currents (5.5 m)' },
                    },
                }
            ),
        ],
    },
    // C6 Coastal Systems: World Tsunami Risk round the Mediterranean and the Black Sea (the app's Examples > C6): the
    // potential set's flood depth colours (never less than what happened), both sets' faults, and the region's waves
    // (their light copy, below), their fronts running from the faults to the coasts
    c6: {
        drift: TSUNAMI,
        bundle: {
            key: 'tsunami',
            ids: [
                'tsunami-potential-risk',
                'tsunami-potential-faults-thrust',
                'tsunami-faults-thrust',
                'tsunami-faults-other',
            ],
        },
        entries: [
            entry('web-tsunami-waves', 'Tsunami waves, Mediterranean and Black Sea', 'wave-fans', {
                type: 'wave-fans',
                path: 'data/WebGlobe/tsunami-waves.json',
            }),
        ],
    },
};

// ── The app, its scene and the globe ─────────────────────────────────
await readDataHome();
const app = createApp();
const vm = new ViewportManager(app);
createScene(app, 'canvas-container', { skipGrid: true, fov: FOV, cameraPosition: [0, 0, DISTANCE], antialias: false });
// A touch screen's lighter globe: at most 1.5 pixels a page pixel (a phone's 2.6 to 3 drew 3 to 4 times the fragments;
// at 1 its thin lines came out 2 to 3 pixels thick), ?dpr= to try others
if (LIGHT) app.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, Number(PARAMS.get('dpr') ?? 1.5)));
// Transparent: the site's background around the globe
app.scene.background = null;
if (app._debugTargetMarker) app._debugTargetMarker.visible = false;
// The camera stays where it is: a drag turns the globe under it (below)
app.controls.enabled = false;
// Small GPU atlases, made before any layer asks for the app's (Host.js makes the terrain's engine when none is set)
app.demEngine = new DEMEngine({ renderer: app.renderer, slots: TERRAIN_SLOTS, chooseEveryMs: CHOOSE_MS });
drapeAtlasFor(app.renderer, DRAPE_SLOTS);
// No corner labels on this page
linkViewport(app, { labels: { update: () => null } });
eventBus.on(DatasetEvents.VISIBILITY_CHANGED, ({ datasetId, visible }) => app.layers.setVisible(datasetId, visible));

/** The globe only (the manifest's view calls it): the layers, the globe's frame and the camera drawn with follow */
app.setProjection = (mode) => {
    if (mode === app.currentProjection) return;
    if (mode === 'spherical') vm.globe.enter(vm.planeView(), null);
    app.volumeRenderer?.setProjection(mode);
    app.layers.setProjection(mode);
    app.currentProjection = mode;
    app.syncCamera?.();
    app.requestRender?.(5);
};

const terrain = () => bundledDataset(app.projectManager, 'gebco');
const terrainLayer = () => (terrain() ? app.layers.get(terrain().id) : null);

/** What `test` returns once it is truthy (checked every 30 ms, at most 10 s; null then) */
function until(test, ms = 10000) {
    return new Promise((resolve) => {
        const start = performance.now();
        const check = () => {
            const value = test();
            if (value || performance.now() - start > ms) resolve(value || null);
            else setTimeout(check, 30);
        };
        check();
    });
}

// ── Turning: a drag and its inertia, a card's region ─────────────────
const canvas = app.renderer.domElement;
const aim = new GlobeViewport();
const turn = { from: new THREE.Quaternion(), to: new THREE.Quaternion(), start: 0, active: false };
const q = new THREE.Quaternion();
let drag = null;
// After a drag the globe carries on at the pointer's last pace and slows down (Kaveh 2026-11-30, "Put some rotation
// inertia on the globe while rotating"): degrees a millisecond, to the right and up
let spin = null;
// Its own turn: from `resumeAt` (performance.now()), easing in; Infinity while held
const rotation = { resumeAt: Infinity };

/**
 * The globe's own turn, eastward as the Earth (its surface moving east: the middle going west), facing the equator
 * again as it goes (a card's region or a drag may have tilted it: its middle turned south or north to latitude 0)
 */
function tickRotation(now, dt) {
    if (drag || wanted || now < rotation.resumeAt) return;
    const ease = Math.min(1, (now - rotation.resumeAt) / EASE_IN_MS);
    const level = -vm.globe.centre().lat * (1 - Math.exp(-dt / LEVEL_MS)) * ease;
    vm.globe.turn(-ROTATION_DEG_S * (dt / 1000) * ease, level);
}

/** @param {number[]|THREE.Quaternion} target - A region's middle ([lon, lat], north up), or the globe's frame */
function turnTo(target) {
    spin = null;
    if (target.isQuaternion) turn.to.copy(target);
    else {
        aim.setCentre(...target);
        turn.to.copy(aim.frame);
    }
    turn.from.copy(vm.globe.frame);
    turn.start = performance.now();
    turn.active = true;
}

function tickTurn(now) {
    if (!turn.active) return;
    const t = Math.min(1, (now - turn.start) / TURN_MS);
    const e = t < 0.5 ? 2 * t * t : 1 - (-2 * t + 2) ** 2 / 2;
    vm.globe.setFrame(q.slerpQuaternions(turn.from, turn.to, e));
    if (t >= 1) turn.active = false;
}

/** The inertia: the globe turned on at its pace, the pace falling by e every SPIN_MS */
function tickSpin(now) {
    if (!spin) return;
    const dt = Math.min(now - spin.at, 50);
    spin.at = now;
    vm.globe.turn(spin.right * dt, spin.up * dt);
    const keep = Math.exp(-dt / SPIN_MS);
    spin.right *= keep;
    spin.up *= keep;
    if (Math.hypot(spin.right, spin.up) < SPIN_STOP) spin = null;
}

/** Degrees the globe turns for a pixel of drag: a radian for the globe's radius on screen */
function degreesPerPixel() {
    const radiusPx = (canvas.clientHeight / 2) * (Math.tan(Math.asin(1 / DISTANCE)) / Math.tan((FOV / 2) * DEG));
    return 1 / DEG / radiusPx;
}

canvas.addEventListener('pointerdown', (event) => {
    drag = { x: event.clientX, y: event.clientY, moves: [] };
    turn.active = false;
    spin = null;
    rotation.resumeAt = Infinity;
    canvas.setPointerCapture(event.pointerId);
});
canvas.addEventListener('pointermove', (event) => {
    if (!drag) return;
    const now = performance.now();
    const k = degreesPerPixel();
    // The surface follows the pointer: right moves the centre west, down moves it north
    const right = -(event.clientX - drag.x) * k;
    const up = (event.clientY - drag.y) * k;
    vm.globe.turn(right, up);
    drag.x = event.clientX;
    drag.y = event.clientY;
    // The pointer's pace over its last moves, for the inertia
    drag.moves.push({ right, up, at: now });
    while (drag.moves.length && now - drag.moves[0].at > PACE_MS) drag.moves.shift();
    // Drawn at once, not at the globe's own pace
    (loopRender ?? app.requestRender)(2);
});
const endDrag = (event) => {
    if (!drag) return;
    const now = performance.now();
    // Let go while moving: the globe carries on (held still first: it stays)
    const recent = drag.moves.filter((m) => now - m.at <= PACE_MS);
    if (event.type === 'pointerup' && recent.length >= 2) {
        const span = Math.max(now - recent[0].at, 16);
        let right = recent.reduce((s, m) => s + m.right, 0) / span;
        let up = recent.reduce((s, m) => s + m.up, 0) / span;
        const pace = Math.hypot(right, up);
        if (pace > SPIN_MAX) {
            right *= SPIN_MAX / pace;
            up *= SPIN_MAX / pace;
        }
        if (pace > SPIN_STOP) spin = { right, up, at: now };
    }
    drag = null;
    // Its own turn again 2 s after, no button pressed meanwhile (a press holds it again)
    rotation.resumeAt = now + RESUME_MS;
    // The keys back to the site's page (Space, the arrows scroll it)
    if (window.parent !== window) window.parent.focus();
};
canvas.addEventListener('pointerup', endDrag);
canvas.addEventListener('pointercancel', endDrag);

// The pointer passing over the globe, the wheel scrolling the page and the keys do not wake PRISM's render loop (it
// draws every frame for 3 s after any of them): the globe draws at its own pace (AMBIENT_FPS), or as a drag moves it
for (const type of ['mousemove', 'wheel', 'keydown']) {
    window.addEventListener(type, (event) => drag || event.stopPropagation(), { capture: true, passive: true });
}

// ── A card's layers ──────────────────────────────────────────────────
const loads = new Map(); // key -> Promise<Dataset[]>
const fades = [];
let wanted = null; // the card last asked for (null: none)
let wantedBox = null; // its box in the frame, as the site sent it
let look = 'both';
let ready = false;

/** A card's datasets: its bundle's rows (those it names), its own entries, or both (C6) */
function load(card) {
    const parts = [];
    if (card.bundle) {
        const { key, ids } = card.bundle;
        parts.push(app.bundles.load(key, { hold: true, only: ids ? (e) => ids.includes(e.id) : null }));
    }
    if (card.entries) {
        parts.push(app.bundles.restore('Web globe', card.entries, { hold: true, ask: false }).then((r) => r.added));
    }
    return Promise.all(parts).then((lists) => lists.flat().filter(Boolean));
}

function datasetsOf(key) {
    if (!loads.has(key)) {
        const p = load(CARDS[key]).then((list) => {
            // Loaded hidden: shown while their card is the one asked for
            for (const d of list) if (wanted !== key) d.setVisible(false);
            return list;
        });
        loads.set(key, p);
    }
    return loads.get(key);
}

function fadeIn(list, card) {
    const now = performance.now();
    for (const d of list) {
        const layer = app.layers.get(d.id);
        const target = card.opacity ?? d.opacity ?? 1;
        layer?.setOpacity?.(0);
        d.setVisible(true);
        if (layer) fades.push({ layer, target, start: now });
    }
}

function tickFades(now) {
    for (let i = fades.length - 1; i >= 0; i--) {
        const f = fades[i];
        const t = Math.min(1, (now - f.start) / FADE_MS);
        f.layer.setOpacity?.(f.target * t);
        if (t >= 1) fades.splice(i, 1);
    }
}

// The relief's opacity (C2 dims it), eased over FADE_MS from where it is
const relief = { from: 1, to: 1, start: 0, value: 1 };

function reliefTo(opacity) {
    if (relief.to === opacity) return;
    Object.assign(relief, { from: relief.value, to: opacity, start: performance.now() });
}

function tickRelief(now) {
    if (relief.value === relief.to) return;
    const t = Math.min(1, (now - relief.start) / FADE_MS);
    relief.value = t >= 1 ? relief.to : relief.from + (relief.to - relief.from) * easeInOut(t);
    terrainLayer()?.setOpacity?.(relief.value);
}

/**
 * @param {string|null} key - The card hovered ('c1' ... 'c6')
 * @param {{left: number, top: number, right: number, bottom: number}|null} [box] - Its box in the frame (CSS pixels)
 */
async function show(key, box = null) {
    const card = (key && CARDS[key]) || null;
    wanted = card ? key : null;
    wantedBox = box;
    currents.want = !!card?.currents;
    if (card?.currents) currents.card = box;
    // A drift card (C3, C5): the one left hidden first, its camera going back
    if (drift.want && drift.key !== (card?.drift ? key : null)) driftLeave();
    if (card?.drift) Object.assign(drift, { want: true, key, config: card.drift, card: box });
    // C4's window and dialog: again from the start once the globe has turned; fading out once left
    const wasPelagia = pelagia.want;
    pelagia.want = !!card?.pelagia;
    if (card?.pelagia) {
        pelagia.card = box;
        if (!wasPelagia) pelagia.shownAt = pelagia.leftAt = 0;
        pelagiaData();
    } else if (wasPelagia) pelagiaLeave();
    if (!ready) return;
    // A card's region turned to, its own turn held meanwhile; a card without layers holds it still where it is (Kaveh
    // 2026-12-02, "block the unwanted globe rotations"); none (the cards left): it turns on from where it is, 2 s
    // after
    if (card?.currents) turnTo(currentsRest());
    else if (card?.drift) turnTo(driftRest());
    else if (card?.pelagia) turnTo(pelagiaRest());
    else if (card?.centre) turnTo(card.centre);
    else rotation.resumeAt = key ? Infinity : performance.now() + RESUME_MS;
    // The other cards' layers hidden; C1's once its cut has closed, C2's as the camera goes back
    for (const [k, p] of loads) {
        if (k === wanted) continue;
        if (CARDS[k].melon) melonLeave();
        else if (CARDS[k].currents) currentsLeave();
        else p.then((list) => list.forEach((d) => d.setVisible(false)));
    }
    terrain()?.setVisible(card?.terrain !== false);
    reliefTo(card?.relief ?? 1);
    app.requestRender(3);
    if (!card || (!card.bundle && !card.entries)) return;
    if (card.melon) {
        melon.want = true;
        // Still on the globe, its cut closing: carried on, no fade
        if (melon.shown) return;
    }
    const list = await datasetsOf(key);
    if (wanted !== key) return;
    fadeIn(list, card);
    if (card.melon) melonReady(list);
    if (card.currents) currentsReady(list);
    if (card.drift) driftReady(list);
}

// ── C1: the watermelon ───────────────────────────────────────────────
// While C1 is hovered the Geographic Clipping cuts the relief (GEBCO, NASA's Blue Marble on it, the coastlines) and
// UU-P07 together, round after round (melon.js: a slice sent east round the globe, closing in on the Mediterranean and
// the Black Sea; a band of latitude down that lune from pole to pole, then up to the seas; their block wandering round
// the side in view), the globe turned meanwhile so the cut faces stay towards the camera. They show the mantle all the
// way round (his "all other areas are also full of data"), the core hollow. PRISM draws a volume over the relief (the
// depth is cleared after the terrain), and the exaggerated seabed lies deeper than the mantle's top: here UU-P07 is
// drawn after the terrain behind an unseen shell at sea level, cut as the relief is (melonMask: depth only), so
// wherever the relief is kept it hides UU-P07, at sea and round the globe's rim too.

const easeInOut = (t) => t * t * (3 - 2 * t);
const isWhole = (b) => b.west <= -180 && b.east >= 180 && b.south <= -90 && b.north >= 90;

const melon = {
    want: false, // C1 shown
    shown: false, // UU-P07 on the globe (under the relief)
    phase: 'idle', // 'idle' | 'running' (its rounds) | 'closing' (C1 left)
    run: null, // the round's own figures (melon.js startRun)
    roundStart: 0,
    from: new THREE.Quaternion(), // where the globe faced as the round started
    state: null, // the cut and the view of the moment (melon.js melonAt)
    closeFrom: 0, // C1 left: the closing's start, the state it closes from
    closeState: null,
    box: WHOLE, // the kept box applied
    volume: null, // UU-P07's layer and dataset
    dataset: null,
};
// Where a round's moment faces (its own: the cards' turn has `aim`)
const melonAim = new GlobeViewport();
const melonFrame = new THREE.Quaternion();

// The kept box for the page's own shaders (the mask, the coastlines): radians, west past east across 180°
const cut = {
    cutBox: { value: new THREE.Vector4(-Math.PI, Math.PI, -Math.PI / 2, Math.PI / 2) },
    cutOn: { value: 0 },
};
const CUT_GLSL = /* glsl */ `
    uniform vec4 cutBox;
    uniform float cutOn;
    bool cutKeeps(vec3 p) {
        if (cutOn < 0.5) return true;
        vec3 d = normalize(p);
        float lon = atan(d.x, d.z);
        float lat = asin(clamp(d.y, -1.0, 1.0));
        bool inLon = cutBox.x <= cutBox.y ? (lon >= cutBox.x && lon <= cutBox.y) : (lon >= cutBox.x || lon <= cutBox.y);
        return inLon && lat >= cutBox.z && lat <= cutBox.w;
    }
`;

const melonMask = new THREE.Mesh(
    new THREE.SphereGeometry(1, 256, 128),
    new THREE.ShaderMaterial({
        uniforms: { maskRadius: { value: 1 }, ...cut },
        vertexShader: /* glsl */ `
            uniform float maskRadius;
            varying vec3 vDir;
            void main() {
                vDir = position;
                gl_Position = projectionMatrix * modelViewMatrix * vec4(position * maskRadius, 1.0);
            }
        `,
        fragmentShader: /* glsl */ `
            ${CUT_GLSL}
            varying vec3 vDir;
            void main() {
                if (!cutKeeps(vDir)) discard;
                gl_FragColor = vec4(0.0);
            }
        `,
        colorWrite: false,
        depthWrite: true,
        transparent: true,
    })
);
melonMask.name = 'web-globe-melon-mask';
melonMask.renderOrder = MELON_ORDER.mask;
melonMask.frustumCulled = false;
melonMask.visible = false;
app.scene.add(melonMask);

/** The relief, UU-P07, the coastlines and the mask cut to a kept box (degrees), when it changed */
function cutTo(box) {
    const b = melon.box;
    if (b.west === box.west && b.east === box.east && b.south === box.south && b.north === box.north) return;
    melon.box = box;
    terrainLayer()?.setClipping(box);
    melon.volume?.setClipping(box);
    cut.cutBox.value.set(box.west * DEG, box.east * DEG, box.south * DEG, box.north * DEG);
    cut.cutOn.value = isWhole(box) ? 0 : 1;
}

/** UU-P07 in, C1 shown: drawn after the relief and the mask; the cuts start once the globe has turned */
function melonReady(list) {
    const dataset = list[0];
    const volume = dataset ? app.layers.get(dataset.id) : null;
    if (!volume?.slot?.meshSpherical) return;
    melon.dataset = dataset;
    melon.volume = volume;
    // Its mesh's own order: its group's would sort it after the depth clear, over the relief
    volume.slot.meshSpherical.renderOrder = MELON_ORDER.volume;
    melonMask.visible = true;
    melon.shown = true;
}

/** C1 left: its cut closes where it is, then UU-P07 hides */
function melonLeave() {
    melon.want = false;
    if (melon.phase === 'closing') return;
    if (melon.phase === 'running' && !isWhole(melon.box)) {
        melon.phase = 'closing';
        melon.closeFrom = performance.now();
        melon.closeState = melon.state;
        return;
    }
    melon.phase = 'idle';
    if (melon.shown) hideMelon();
}

/** A round starts (at `at`, performance.now()) from where the globe faces */
function startRound(at) {
    melon.run = startRun(vm.globe.centre().lon);
    melon.from.copy(vm.globe.frame);
    melon.roundStart = at;
    melon.phase = 'running';
}

function hideMelon() {
    cutTo(WHOLE);
    melon.dataset?.setVisible(false);
    melonMask.visible = false;
    melon.shown = false;
}

/** The globe turned to face the round's moment, eased in from where it faced over the slice's opening */
function faceMelon(view, t) {
    if (drag || spin || turn.active) return;
    melonAim.setCentre(view.lon, view.lat);
    const k = t < OPENING_MS ? easeInOut(t / OPENING_MS) : 1;
    vm.globe.setFrame(melonFrame.slerpQuaternions(melon.from, melonAim.frame, k));
}

/** The cut of the moment (at the globe's own pace): C1's rounds, or their closing once C1 is left */
function tickMelon(now) {
    if (!melon.volume) return;
    const relief = terrainLayer()?.renderer?._globeQuadtree?.material?.uniforms;
    if (relief?.globeRadius) melonMask.material.uniforms.maskRadius.value = relief.globeRadius.value;
    if (melon.phase === 'idle') {
        // UU-P07 in and the globe turned to C1's region
        if (!melon.want || !melon.shown || turn.active) return;
        startRound(now);
    }
    if (melon.phase === 'closing') {
        const t = Math.min(1, (now - melon.closeFrom) / MELON_CLOSE_MS);
        melon.state = toWhole(melon.closeState, easeInOut(t));
        if (t >= 1) {
            // Shown again meanwhile: a new round once the globe has turned to C1's region
            melon.phase = 'idle';
            if (!melon.want) {
                hideMelon();
                return;
            }
        }
    }
    if (melon.phase === 'running') {
        // Round after round (and past any the hidden tab missed)
        while (now - melon.roundStart >= ROUND_MS) startRound(melon.roundStart + ROUND_MS);
        const t = now - melon.roundStart;
        melon.state = melonAt(t, melon.run);
        faceMelon(melon.state.view, t);
    }
    cutTo(keptBox(melon.state));
}

// ── C2: the currents ─────────────────────────────────────────────────
// While C2 is hovered the Mediterranean's surface currents run live on the globe, as the app draws them (smoke, its
// trails), the sea turned beside the card: its middle under the pin, a point of the screen between the globe's western
// rim and the card. Then round after round the camera dives into the currents and comes back out (currents.js): what
// lies under the pin stays there, as under the pointer for PRISM's wheel, the camera swinging over it as it comes down
// and the globe turning meanwhile to bring the dive's places under the pin.

const currents = {
    want: false, // C2 shown
    shown: false, // the currents on the globe
    phase: 'idle', // 'idle' | 'running' (its rounds) | 'closing' (C2 left: the camera back to rest)
    roundStart: 0,
    card: null, // the card's box in the frame (CSS pixels), as the site sent it
    at: { near: 0, overhead: 0, zoom: 0 }, // where the camera is (currents.js)
    closeFrom: 0, // C2 left: the camera's way back, from where
    closeAt: null,
    dataset: null,
    layer: null,
};
const REST = new THREE.Vector3(0, 0, DISTANCE); // the camera at rest (the scene's)
const pin = {
    ray: new THREE.Vector3(), // through the pin, unit length (the camera never turns: the same from anywhere)
    reach: 0, // from the camera at rest to the sea along it
    turn: new THREE.Quaternion(), // the globe's middle to the sea under the pin, inverted (frameFor)
    aim: new GlobeViewport(),
    frame: new THREE.Quaternion(),
    sea: new THREE.Vector3(),
    above: new THREE.Vector3(),
};
const FRONT = new THREE.Vector3(0, 0, 1);

/**
 * The pin, west of the card (his "put the Med a bit on the west, so the card itself does not hide the Med"): halfway
 * between the globe's western rim and the card's left side (east of the card when the west has no room), PIN_UP of
 * the globe's radius above its middle; the line through it, and where it meets the sea from the camera at rest.
 * @returns {'west'|'east'|'middle'} The pin's side of the card
 */
function placePin(box = currents.card, share = 0.5) {
    const w = canvas.clientWidth;
    const h = canvas.clientHeight;
    const radius = (GLOBE_SHARE * h) / 2;
    const west = Math.max(0, w / 2 - radius);
    const east = Math.min(w, w / 2 + radius);
    const card = box ?? { left: w / 2 - 0.4 * radius, right: w / 2 + 0.4 * radius };
    let x;
    let side = 'middle';
    if (card.left - west >= 0.4 * radius) {
        x = Math.max(west + 0.25 * radius, west + (card.left - west) * share);
        side = 'west';
    } else if (east - card.right >= 0.4 * radius) {
        x = Math.min(east - 0.25 * radius, (card.right + east) / 2);
        side = 'east';
    } else x = w / 2 - 0.5 * radius;
    const y = h / 2 - PIN_UP * radius;
    const t = Math.tan((FOV / 2) * DEG);
    pin.ray.set(((2 * x) / w - 1) * t * (w / h), (1 - (2 * y) / h) * t, -1).normalize();
    pin.reach = seaAlong(REST);
    return side;
}

/**
 * Where the pin's line from `from` meets the sea where the currents lie (|from + s ray| = r, the nearer; past the rim,
 * its nearest point), and the turn bringing the globe's middle there
 * @returns {number} Its distance from `from`
 */
function seaAlong(from) {
    const r = GLOBE_R.s111;
    const b = from.dot(pin.ray);
    const disc = b * b - (from.lengthSq() - r * r);
    const reach = disc > 0 ? -b - Math.sqrt(disc) : -b;
    pin.sea.copy(from).addScaledVector(pin.ray, reach).normalize();
    pin.turn.setFromUnitVectors(FRONT, pin.sea).invert();
    return reach;
}

/**
 * The globe's frame with `spot` under the pin, north up there: the frame facing it (its middle at the front, +Z),
 * then turned to the sea under the pin (the frame maps the globe's middle to the front: rotation() is its inverse)
 */
function frameFor(spot) {
    pin.aim.setCentre(spot.lon, spot.lat);
    return pin.frame.copy(pin.aim.frame).multiply(pin.turn);
}

/** C2's region: the sea's middle under the pin, the camera at rest */
function currentsRest() {
    placePin();
    return frameFor(MED).clone();
}

/**
 * The camera `near` of its way from rest to the ground under the pin along their line, and `overhead` of its way over
 * to straight above that ground at the same height (on the pin's line through the globe's centre: the camera never
 * turns); what lies under the pin from there. The smoke's dots kept DOT_PX across (PRISM sizes them by their distance:
 * nearest they grew 12 times).
 */
function placeCamera({ near, overhead, zoom }) {
    currents.at = { near, overhead, zoom };
    const reach = aimCamera(near, overhead);
    const px = DOT_PX.rest + (DOT_PX.near - DOT_PX.rest) * zoom;
    currents.layer?.renderer?.setSmokeOptions?.({ pointSize: px * reach });
}

/** The camera on the pin's line `near` of its way, `overhead` of its way over the sea there (C2's dives, C3's view) */
function aimCamera(near, overhead) {
    const height = (1 - near) * pin.reach;
    const camera = app.userCamera.position.copy(REST).addScaledVector(pin.ray, near * pin.reach);
    if (overhead > 0) camera.lerp(pin.above.copy(pin.ray).multiplyScalar(-(GLOBE_R.s111 + height)), overhead);
    return seaAlong(camera);
}

/** The currents in, C2 shown: the dives start once the globe has turned */
function currentsReady(list) {
    currents.dataset = list[0] ?? null;
    currents.layer = currents.dataset ? app.layers.get(currents.dataset.id) : null;
    currents.shown = !!currents.dataset;
    placeCamera(currents.at);
}

/** C2 left: the currents hide, the camera goes back to rest from where it is */
function currentsLeave() {
    currents.want = false;
    if (currents.shown) currents.dataset?.setVisible(false);
    currents.shown = false;
    if (currents.at.near > 0 || currents.at.overhead > 0) {
        currents.phase = 'closing';
        currents.closeFrom = performance.now();
        currents.closeAt = currents.at;
    } else if (currents.phase === 'running') currents.phase = 'idle';
}

/** The dive of the moment (at the globe's own pace), or the camera's way back once C2 is left */
function tickCurrents(now) {
    if (currents.phase === 'closing') {
        const t = Math.min(1, (now - currents.closeFrom) / CURRENTS_CLOSE_MS);
        const k = 1 - easeInOut(t);
        const from = currents.closeAt;
        placeCamera({ near: from.near * k, overhead: from.overhead * k, zoom: from.zoom * k });
        if (t < 1) return;
        currents.phase = 'idle';
    }
    if (currents.phase === 'idle') {
        // The currents in, the globe turned to C2's region, the other cards' cameras back at rest
        if (!currents.want || !currents.shown || turn.active || !othersAtRest(currents)) return;
        currents.phase = 'running';
        currents.roundStart = now;
    }
    // Round after round (and past any the hidden tab missed)
    while (now - currents.roundStart >= CURRENTS_ROUND_MS) currents.roundStart += CURRENTS_ROUND_MS;
    const moment = currentsAt(now - currents.roundStart);
    // The card's box as sent, the frame's size now
    placePin();
    placeCamera(moment);
    if (!drag && !spin && !turn.active) vm.globe.setFrame(frameFor(moment.spot));
}

// ── C3, C5 and C6: the sea beside the card ───────────────────────────
// While C3, C5 or C6 is hovered its layers show on the globe, the sea turned beside the card under C2's pin, the
// camera eased a little nearer along the pin's line; a drift's time round after round, held a moment at its end. C3:
// the marine litter drift (its parcels released from the river outlets through 2025, drifting, beaching, its
// accumulation map growing where the litter gathers). C5: JellyWatch's jellyfish (summer 2013, from the source zones,
// drifting, a cross where one dies) and the currents that moved them, as arrows. C6: the tsunamis of the
// Mediterranean and the Black Sea, nothing to play (their waves run on their own). Each card's own settings: its
// `drift` (LITTER, JELLY, TSUNAMI); one shown at a time.

const drift = {
    key: null, // the card whose drift is shown, or was last
    want: false, // that card shown
    config: null, // its settings (LITTER, JELLY)
    card: null, // the card's box in the frame (CSS pixels), as the site sent it
    shown: false, // the drift on the globe
    phase: 'idle', // 'idle' | 'running' (the camera in, its rounds) | 'closing' (the card left: the camera back to rest)
    start: 0, // the phase's start
    at: { near: 0, overhead: 0 }, // where the camera is (aimCamera)
    from: null, // the card left: the camera's way back, from where and how long
    dataset: null,
    layer: null,
};

/**
 * The place under the pin: the card's spot; with a region, its part `lead` from the end away from the card when the
 * pin is beside it (west of the card: the region's east under the pin, the rest of it further west), so the whole
 * region lies on the card's free side
 */
function driftSpot(c, side) {
    if (!c.region || side === 'middle') return c.spot;
    const { west, east, lead } = c.region;
    return { lon: side === 'west' ? east - lead * (east - west) : west + lead * (east - west), lat: c.spot.lat };
}

/** A drift card's region: its sea's spot under the pin, the camera at rest */
function driftRest() {
    const side = placePin(drift.card, drift.config.pinShare);
    return frameFor(driftSpot(drift.config, side)).clone();
}

function driftCamera(near, overhead) {
    drift.at = { near, overhead };
    aimCamera(near, overhead);
}

/**
 * The drift in, its card shown: drawn smaller than the app draws it; its time starts once the globe has turned (a card
 * with nothing to play, C6: its layers as they are)
 */
function driftReady(list) {
    drift.dataset = list[0] ?? null;
    drift.layer = drift.dataset ? app.layers.get(drift.dataset.id) : null;
    drift.shown = !!drift.layer;
    const layer = drift.layer;
    const look = drift.config.look;
    if (!layer || !look) return;
    layer.ready?.then(() => {
        layer.setPointSize(look.point);
        layer.setDeadSize(look.dead);
        layer.setTrailHours(look.trailHours);
        layer.setTrailWidth(look.trailWidth);
        if (look.map != null) layer.setDensityOpacity(look.map);
        if (look.currents) layer.setCurrentsVisible(true);
        layer.setProgress(0);
    });
}

/** Its card left: the drift hides, the camera goes back to rest from where it is */
function driftLeave() {
    drift.want = false;
    if (drift.shown) drift.dataset?.setVisible(false);
    drift.shown = false;
    if (drift.at.near > 0 || drift.at.overhead > 0) {
        drift.phase = 'closing';
        drift.start = performance.now();
        drift.from = { ...drift.at, ms: drift.config.closeMs };
    } else drift.phase = 'idle';
}

/** The camera eased in and the drift's moment (at the globe's own pace), or the camera's way back once left */
function tickDrift(now) {
    if (drift.phase === 'closing') {
        const t = Math.min(1, (now - drift.start) / drift.from.ms);
        const k = 1 - easeInOut(t);
        driftCamera(drift.from.near * k, drift.from.overhead * k);
        if (t < 1) return;
        drift.phase = 'idle';
    }
    if (drift.phase === 'idle') {
        // The drift in, the globe turned to its region, the other cards' cameras back at rest
        if (!drift.want || !drift.shown || turn.active || !othersAtRest(drift)) return;
        drift.phase = 'running';
        drift.start = now;
    }
    const c = drift.config;
    const t = now - drift.start;
    const e = easeInOut(Math.min(1, t / c.easeMs));
    // The card's box as sent, the frame's size now
    const side = placePin(drift.card, c.pinShare);
    driftCamera(c.view.near * e, c.view.overhead * e);
    if (!drag && !spin && !turn.active) vm.globe.setFrame(frameFor(driftSpot(c, side)));
    // Its time, then a moment at its end; again (and past any the hidden tab missed)
    if (!c.playMs) return;
    const round = c.playMs + c.holdMs;
    drift.layer?.setProgress(Math.min(1, (t % round) / c.playMs));
}

/** Whether the cards' cameras but `self`'s are back at rest: one card moves the camera at a time (C2, C3 / C5, C4) */
function othersAtRest(self) {
    return [currents, drift, pelagia].every((user) => user === self || user.phase === 'idle');
}

// ── C4: the jellyfish and the Venn flower ────────────────────────────
// While C4 is hovered Pelagia noctiluca's records light up beside the card (the globe turned as for C2 and C3, the
// camera then eased a little nearer as C3's). Once the globe has turned, MetaCube's view pops up in a small window on
// the frame's side away from the card, the Venn flower of his picture turning in it (its render target drawn by the
// page's renderer before each frame, shown by a quad over the screen under the window's DOM bar and labels), and the
// app's pinned dialog hops from record to record, west to east, below the window (else wherever it hides the least of
// the card, the window and the records' sea), a line from it to the record's dot, the dot ringed in its source's colour.

const pelagia = {
    want: false, // C4 shown
    phase: 'idle', // the camera: 'idle' | 'running' (eased in, held) | 'closing' (C4 left: back to rest)
    start: 0, // the phase's start
    at: { near: 0, overhead: 0 }, // where the camera is (aimCamera)
    from: null, // C4 left: the camera's way back, from where
    card: null, // the card's box in the frame (CSS pixels), as the site sent it
    data: null, // its records and flower read (at the first hover): Promise
    records: null, // pelagia-records.json (prism-web-records/v1)
    venn: null, // the flower's render target (venn.js)
    quad: null, // the target on the screen
    dom: null, // the window, its labels, the dialog, its line and ring
    shownAt: 0, // the window's start (the globe turned); 0: not shown
    leftAt: 0, // C4 left: the fade's start
    hop: -1, // the dialog's record
    box: null, // the window's box (CSS pixels)
};
const recordAt = new THREE.Vector3();
const cameraAt = new THREE.Vector3();

/** C4's region: the Mediterranean's middle under the pin, the camera at rest */
function pelagiaRest() {
    placePin(pelagia.card, PELAGIA_PIN_SHARE);
    return frameFor(PELAGIA_SPOT).clone();
}

function pelagiaCamera(near, overhead) {
    pelagia.at = { near, overhead };
    aimCamera(near, overhead);
}

/** C4 left: its window and dialog fade out, the camera goes back to rest from where it is */
function pelagiaLeave() {
    if (pelagia.shownAt) pelagia.leftAt = performance.now();
    if (pelagia.at.near > 0 || pelagia.at.overhead > 0) {
        pelagia.phase = 'closing';
        pelagia.start = performance.now();
        pelagia.from = pelagia.at;
    } else pelagia.phase = 'idle';
}

/** The camera eased in once the globe has turned (at the globe's own pace), or its way back once C4 is left */
function tickPelagia(now) {
    if (pelagia.phase === 'closing') {
        const t = Math.min(1, (now - pelagia.start) / PELAGIA_CLOSE_MS);
        const k = 1 - easeInOut(t);
        pelagiaCamera(pelagia.from.near * k, pelagia.from.overhead * k);
        if (t < 1) return;
        pelagia.phase = 'idle';
    }
    if (pelagia.phase === 'idle') {
        // The globe turned to C4's region, C2's and C3's cameras back at rest
        if (!pelagia.want || turn.active || !othersAtRest(pelagia)) return;
        pelagia.phase = 'running';
        pelagia.start = now;
    }
    const e = easeInOut(Math.min(1, (now - pelagia.start) / PELAGIA_EASE_MS));
    // The card's box as sent, the frame's size now
    placePin(pelagia.card, PELAGIA_PIN_SHARE);
    pelagiaCamera(PELAGIA_VIEW.near * e, PELAGIA_VIEW.overhead * e);
    if (!drag && !spin && !turn.active) vm.globe.setFrame(frameFor(PELAGIA_SPOT));
}

/** Its records and flower, read once (at the first hover); its window and dialog made */
function pelagiaData() {
    pelagia.data ??= Promise.all(
        ['data/WebGlobe/pelagia-records.json', 'data/WebGlobe/venn-legionella.json'].map((path) =>
            fetch(dataUrl(path)).then((r) => {
                if (!r.ok) throw new Error(`${path}: HTTP ${r.status}`);
                return r.json();
            })
        )
    )
        .then(([records, venn]) => {
            pelagia.records = records;
            pelagia.venn = new VennTarget(venn);
            pelagia.quad = vennQuad(pelagia.venn.target.texture);
            app.scene.add(pelagia.quad);
            pelagia.dom = pelagiaDom(pelagia.venn.labels);
        })
        .catch((err) => console.warn('The web globe: C4 not drawn,', err.message));
    return pelagia.data;
}

/** The window (the app's MetaCube view: its bar, its view, the strains' labels), the dialog, its line and ring */
function pelagiaDom(labels) {
    const make = (tag, className, parent = document.body) => {
        const el = document.createElement(tag);
        el.className = className;
        parent.append(el);
        return el;
    };
    const win = make('div', 'c4 c4-window');
    const bar = make('div', 'c4-window__bar', win);
    bar.innerHTML = '<span>MetaCube view - sample source: KEGG</span><span class="c4-window__buttons">− □ ×</span>';
    const view = make('div', 'c4-window__view', win);
    const names = labels.map((l) => {
        const el = make('div', 'c4-label', view);
        el.textContent = l.name;
        return el;
    });
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('class', 'c4 c4-line');
    const line = document.createElementNS('http://www.w3.org/2000/svg', 'line');
    svg.append(line);
    document.body.append(svg);
    const ring = make('div', 'c4 c4-ring');
    const dialog = make('div', 'c4 c4-dialog');
    dialog.innerHTML = '<span class="c4-dialog__close">×</span><div class="c4-dialog__body"></div>';
    return { win, view, names, svg, line, ring, dialog, body: dialog.lastElementChild, size: null };
}

/** The window's view and the dialog smaller in a low frame (their full sizes from 900 px), both fitting one column */
function layoutScale(h) {
    return clamp(h / 900, 0.75, 1);
}

const escapeHtml = (text) =>
    String(text).replace(
        /[&<>"']/g,
        (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]
    );

/**
 * A record's dialog as the app pins it (featureTooltipHTML: its row's name, its place and depth, its fields), the
 * species' picture under the name with its credit (the app's own reads only https pictures: this one is the page's)
 */
function dialogHtml({ source, feature }, picture) {
    const title = `Pelagia noctiluca — ${source.toUpperCase()} records`;
    const colour = Number.parseInt(PELAGIA_COLOURS[source].slice(1), 16);
    const html = featureTooltipHTML(null, { name: title }, feature, { color: colour, label: title, ownHeights: true });
    const credit = [picture.credit, picture.licence, picture.source].filter(Boolean).map(escapeHtml).join(' · ');
    const image =
        `<img src="${escapeHtml(dataUrl(`data/WebGlobe/${picture.file}`))}" alt="" class="c4-dialog__picture">` +
        `<div class="c4-dialog__credit"><span>${credit}</span></div>`;
    const at = html.indexOf('</div>') + '</div>'.length;
    return html.slice(0, at) + image + html.slice(at);
}

/** Where a place on the globe's ground shows (CSS pixels of the frame), null on its far side */
function screenOf(lon, lat) {
    const p = recordAt.fromArray(lonLatToSphere(lon, lat, GLOBE_R.dem));
    cameraAt.setFromMatrixPosition(app.camera.matrixWorld);
    if (p.dot(cameraAt.sub(p)) <= 0) return null;
    p.project(app.camera);
    return { x: ((p.x + 1) / 2) * canvas.clientWidth, y: ((1 - p.y) / 2) * canvas.clientHeight };
}

const grown = (b, by) => ({ left: b.left - by, top: b.top - by, right: b.right + by, bottom: b.bottom + by });
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
function overlap(a, b) {
    const w = Math.min(a.right, b.right) - Math.max(a.left, b.left);
    const h = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
    return w > 0 && h > 0 ? w * h : 0;
}

/** The window: on the side of the frame away from the card, high, else low; the other side when the card is there */
function placeWindow(view, w, h) {
    const width = view.width + 2;
    const height = view.height + VENN_VIEW.bar + 2;
    const card = pelagia.card;
    const right = !card || (card.left + card.right) / 2 < w / 2;
    const xs = right ? [w - MARGIN_PX - width, MARGIN_PX] : [MARGIN_PX, w - MARGIN_PX - width];
    const ys = [MARGIN_PX + 0.06 * h, h - MARGIN_PX - height];
    let first = null;
    for (const left of xs) {
        for (const top of ys) {
            const box = { left, top, right: left + width, bottom: top + height };
            first ??= box;
            if (!card || !overlap(box, grown(card, 12))) return box;
        }
    }
    return first;
}

/** The records' sea on screen: the box round its near side's points (null: none in view) */
function seaOnScreen() {
    const { west, east, south, north } = PELAGIA_SEA;
    let box = null;
    for (let i = 0; i <= 6; i++) {
        for (let j = 0; j <= 4; j++) {
            const p = screenOf(west + ((east - west) * i) / 6, south + ((north - south) * j) / 4);
            if (!p) continue;
            box ??= { left: p.x, top: p.y, right: p.x, bottom: p.y };
            box.left = Math.min(box.left, p.x);
            box.right = Math.max(box.right, p.x);
            box.top = Math.min(box.top, p.y);
            box.bottom = Math.max(box.bottom, p.y);
        }
    }
    return box;
}

/**
 * The dialog: under the window, in its column (else above it), else beside its record's dot; the one hiding the least
 * of the card, the window and the records' sea
 */
function placeDialog(point, size, w, h) {
    const gap = 36;
    const card = pelagia.card;
    const win = pelagia.box;
    const sea = seaOnScreen();
    const avoid = [
        [card && grown(card, 10), 1],
        [win && grown(win, 10), 1],
        [sea, 1],
        [{ left: point.x - 14, top: point.y - 14, right: point.x + 14, bottom: point.y + 14 }, 50],
    ].filter(([b]) => b);
    const candidates = [];
    if (win) {
        // Its edge on the frame's side lined up with the window's
        const x = win.left < w / 2 ? win.left : win.right - size.width;
        candidates.push([x, win.bottom + 16], [x, win.top - 16 - size.height]);
    }
    const awayRight = !card || (card.left + card.right) / 2 < point.x;
    const right = [point.x + gap, point.y - size.height / 2];
    const left = [point.x - gap - size.width, point.y - size.height / 2];
    candidates.push(
        ...(awayRight ? [right, left] : [left, right]),
        [point.x - size.width / 2, point.y - gap - size.height],
        [point.x - size.width / 2, point.y + gap]
    );
    let best = null;
    for (const [cx, cy] of candidates) {
        const x = clamp(cx, MARGIN_PX, w - MARGIN_PX - size.width);
        const y = clamp(cy, MARGIN_PX, h - MARGIN_PX - size.height);
        const box = { left: x, top: y, right: x + size.width, bottom: y + size.height };
        const cost = avoid.reduce((sum, [b, weight]) => sum + weight * overlap(box, b), 0);
        if (!best || cost < best.cost) best = { box, cost };
        if (cost === 0) break;
    }
    return best.box;
}

function hidePelagia() {
    const dom = pelagia.dom;
    if (pelagia.quad) pelagia.quad.visible = false;
    if (!dom) return;
    for (const el of [dom.win, dom.dialog, dom.ring, dom.svg]) el.style.display = 'none';
}

/**
 * Before each frame: the window popping in once the globe has turned (fading out once C4 is left), the flower drawn
 * into its target at its turn of the moment, its labels, the dialog's record of the moment
 */
function drawPelagia(now) {
    const p = pelagia;
    if (!p.venn || !ready) return;
    if (p.want && !p.shownAt && !turn.active) {
        p.shownAt = now;
        p.hop = -1;
    }
    let fade = 0;
    if (p.want && p.shownAt) fade = easeInOut(Math.min(1, (now - p.shownAt) / POP_MS));
    else if (!p.want && p.leftAt) fade = 1 - Math.min(1, (now - p.leftAt) / LEAVE_MS);
    if (fade <= 0) {
        hidePelagia();
        if (!p.want) p.shownAt = p.leftAt = 0;
        return;
    }
    const w = canvas.clientWidth;
    const h = canvas.clientHeight;
    app.camera.updateMatrixWorld();

    // The window, rising a little as it appears
    const scale = layoutScale(h);
    const view = { width: Math.round(VENN_VIEW.width * scale), height: Math.round(VENN_VIEW.height * scale) };
    const box = placeWindow(view, w, h);
    const rise = 14 * (1 - fade);
    p.box = box;
    Object.assign(p.dom.win.style, {
        display: 'block',
        left: `${box.left}px`,
        top: `${box.top + rise}px`,
        width: `${view.width}px`,
        opacity: fade,
    });
    Object.assign(p.dom.view.style, { width: `${view.width}px`, height: `${view.height}px` });
    // Its view: the flower drawn into the render target, the quad under the window's view
    p.venn.setSize(view.width, view.height, Math.min(2, window.devicePixelRatio || 1));
    p.venn.draw(app.renderer, now - p.shownAt);
    p.quad.place(box.left + 1, box.top + rise + 1 + VENN_VIEW.bar, view.width, view.height, w, h);
    p.quad.material.uniforms.opacity.value = fade;
    p.quad.visible = true;
    p.venn.labelsAt().forEach((l, i) => {
        p.dom.names[i].style.transform = `translate(${l.x}px, ${l.y}px) translate(-50%, -50%)`;
    });
    drawDialog(now, w, h, fade);
}

/** The dialog of the moment's record (each HOP_MS, fading in and out), its line to the record's dot and its ring */
function drawDialog(now, w, h, fade) {
    const p = pelagia;
    const dom = p.dom;
    const records = p.records.records;
    const t = now - p.shownAt - DIALOG_DELAY_MS;
    const hide = () => {
        for (const el of [dom.dialog, dom.ring, dom.svg]) el.style.display = 'none';
    };
    if (t < 0 || !records.length) return hide();
    const hop = Math.floor(t / HOP_MS) % records.length;
    const record = records[hop];
    const colour = PELAGIA_COLOURS[record.source];
    if (hop !== p.hop) {
        p.hop = hop;
        dom.body.innerHTML = dialogHtml(record, p.records.picture);
        // Measured at the frame's corner: its own width, not the room left where the last one stood
        Object.assign(dom.dialog.style, { display: 'block', left: '0px', top: '0px' });
        dom.size = { width: dom.dialog.offsetWidth, height: dom.dialog.offsetHeight };
        dom.ring.style.color = colour;
        dom.line.setAttribute('stroke', colour);
    }
    const [lon, lat] = record.feature.geometry.coordinates;
    const point = screenOf(lon, lat);
    if (!point) return hide();
    const phase = t % HOP_MS;
    const opacity = Math.min(1, phase / HOP_FADE_MS, (HOP_MS - phase) / HOP_FADE_MS) * fade;
    const scale = layoutScale(h);
    const box = placeDialog(point, { width: dom.size.width * scale, height: dom.size.height * scale }, w, h);
    Object.assign(dom.dialog.style, {
        display: 'block',
        left: `${box.left}px`,
        top: `${box.top + 8 * (1 - Math.min(1, phase / HOP_FADE_MS))}px`,
        transform: `scale(${scale})`,
        opacity,
    });
    Object.assign(dom.ring.style, { display: 'block', left: `${point.x}px`, top: `${point.y}px`, opacity });
    // The line from the dot to the dialog's nearest edge
    const x = clamp(point.x, box.left, box.right);
    const y = clamp(point.y, box.top, box.bottom);
    dom.svg.style.display = 'block';
    dom.svg.style.opacity = opacity;
    dom.line.setAttribute('x1', point.x);
    dom.line.setAttribute('y1', point.y);
    dom.line.setAttribute('x2', x);
    dom.line.setAttribute('y2', y);
}

/** The prototype's looks: the relief in its colours (dimmed by the site), its mesh in fine lines, or both */
function setLook(name) {
    look = name;
    if (!ready) return;
    app.projectManager.getDataset(COAST)?.setVisible(name !== 'dimmed');
    terrainLayer()?.setWireframe?.(name === 'lines');
    driftCoast();
    app.requestRender(3);
}

// ── The coastline's colours ──────────────────────────────────────────
/** Rainbow PRISM in 256 colours, its sRGB values as drawn (no colour space: the shader writes them as read) */
function rainbowMap() {
    const data = new Uint8Array(256 * 4);
    for (let i = 0; i < 256; i++) data.set([...rampColour(RAINBOW, i / 255), 255], i * 4);
    const map = new THREE.DataTexture(data, 256, 1);
    map.minFilter = THREE.LinearFilter;
    map.magFilter = THREE.LinearFilter;
    map.needsUpdate = true;
    return map;
}
const ramp = {
    rampMap: { value: rainbowMap() },
    rampRepeats: { value: REPEATS },
    rampPhase: { value: 0 },
};

/**
 * The coastline's globe material (its renderer's, made once) given the ramp: each fragment takes the ramp's colour at
 * its longitude (the globe's frame: x = cos lat sin lon, z = cos lat cos lon), in mirrored periods round the globe
 * shifted east by the phase; its single colour no longer read, its fade towards the far side kept.
 */
function rainbowCoast() {
    const material = app.layers.get(COAST)?.renderer?._sphericalMat?.();
    if (!material || material.uniforms.rampMap) return;
    const source = material.fragmentShader;
    material.fragmentShader = source
        .replace(
            'uniform vec3 color;',
            'uniform vec3 color;\nuniform sampler2D rampMap;\nuniform float rampRepeats;\nuniform float rampPhase;\n' +
                CUT_GLSL
        )
        .replace(
            'gl_FragColor = vec4(color, opacity);',
            // Cut with the relief (C1's watermelon)
            'if (!cutKeeps(vPosition)) discard;\n' +
                'float x = fract(atan(vPosition.x, vPosition.z) / 6.2831853 * rampRepeats * 0.5 - rampPhase);\n' +
                'gl_FragColor = vec4(texture2D(rampMap, vec2(1.0 - abs(2.0 * x - 1.0), 0.5)).rgb, opacity);'
        );
    const laid = material.fragmentShader;
    if (
        !laid.includes('uniform sampler2D rampMap;') ||
        !laid.includes('texture2D(rampMap') ||
        !laid.includes('cutKeeps(vPosition)')
    ) {
        material.fragmentShader = source;
        console.warn('The web globe: the coastline shader changed, its rainbow not laid');
        return;
    }
    Object.assign(material.uniforms, ramp, cut);
    material.needsUpdate = true;
}

/** The ramp's drift of the moment: a period a CYCLE_MS (each coast blue to red and back), by the clock */
function driftCoast() {
    ramp.rampPhase.value = (Date.now() % CYCLE_MS) / CYCLE_MS;
}

// ── The band of light: the globe's mesh inside it ────────────────────
// Where it lies on screen (drawing-buffer pixels): its middle line's offset from the globe's centre along its normal
// (down-right: the band runs from upper right to lower left), its half-width and the half-width fully lit
const band = {
    centre: { value: new THREE.Vector2() },
    normal: { value: new THREE.Vector2(Math.SQRT1_2, -Math.SQRT1_2) },
    offset: { value: 0 },
    half: { value: 1 },
    core: { value: 0 },
    strength: { value: 0 },
};
const BAND_GLSL = /* glsl */ `
    uniform vec2 bandCentre;
    uniform vec2 bandNormal;
    uniform float bandOffset;
    uniform float bandHalf;
    uniform float bandCore;
    uniform float bandStrength;
    float bandMask() {
        float d = abs(dot(gl_FragCoord.xy - bandCentre, bandNormal) - bandOffset);
        return bandStrength * (1.0 - smoothstep(bandCore, bandHalf, d));
    }
`;
const bandUniforms = () => ({
    bandCentre: band.centre,
    bandNormal: band.normal,
    bandOffset: band.offset,
    bandHalf: band.half,
    bandCore: band.core,
    bandStrength: band.strength,
});

/**
 * The mesh: a longitude / latitude grid of unit directions, each its height (metres) once read, sea level before.
 * Typed arrays throughout (0.3°: about 720,000 points, 1.4 million lines), made once the globe shows (meshHeights)
 */
function meshGeometry() {
    const cols = MESH_CELLS;
    const rows = MESH_CELLS / 2;
    const count = (cols + 1) * (rows + 1);
    const dirs = new Float32Array(count * 3);
    const lonLat = new Float32Array(count * 2);
    for (let j = 0, k = 0; j <= rows; j++) {
        for (let i = 0; i <= cols; i++, k++) {
            lonLat[k * 2] = -180 + (360 * i) / cols;
            lonLat[k * 2 + 1] = 90 - (180 * j) / rows;
            lonLatToSphere(lonLat[k * 2], lonLat[k * 2 + 1], 1, dirs, k * 3);
        }
    }
    // Parallels (not the poles' points) and meridians (180°W once), as line pairs. Towards the poles the meridians
    // close in (a cell's width shrinks with the cosine of its latitude): one in 2, 4, 8 ... kept there, so a cell keeps
    // about its size on the ground (at 0.7° all 512 met near a pole as a solid fan of colour)
    const at = (i, j) => j * (cols + 1) + i;
    const every = (j) =>
        Math.min(cols / 4, 2 ** Math.floor(Math.log2(1 / Math.cos(Math.abs(90 - (180 * (j + 0.5)) / rows) * DEG))));
    let pairs = (rows - 1) * cols;
    for (let j = 0; j < rows; j++) pairs += Math.ceil(cols / every(j));
    const index = new Uint32Array(pairs * 2);
    let n = 0;
    for (let j = 1; j < rows; j++) {
        for (let i = 0; i < cols; i++) {
            index[n++] = at(i, j);
            index[n++] = at(i + 1, j);
        }
    }
    for (let j = 0; j < rows; j++) {
        const step = every(j);
        for (let i = 0; i < cols; i += step) {
            index[n++] = at(i, j);
            index[n++] = at(i, j + 1);
        }
    }
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(dirs, 3));
    geometry.setAttribute('height', new THREE.BufferAttribute(new Float32Array(count), 1));
    geometry.setIndex(new THREE.BufferAttribute(index, 1));
    geometry.userData.lonLat = lonLat;
    geometry.userData.read = new Uint8Array(count);
    return geometry;
}

// Its grid made once the globe shows (meshHeights): none before
const mesh = new THREE.LineSegments(
    new THREE.BufferGeometry(),
    new THREE.ShaderMaterial({
        uniforms: {
            ...bandUniforms(),
            globeRadius: { value: 1 },
            rescaleSurface: { value: 0 },
            rescaleDepth: { value: 0 },
            lineAlpha: { value: MESH_ALPHA },
            // The coastlines' own ramp and drift (the same uniforms: always in step with them)
            ...ramp,
        },
        vertexShader: /* glsl */ `
            attribute float height;
            uniform float globeRadius;
            uniform float rescaleSurface;
            uniform float rescaleDepth;
            varying vec3 vDir;
            varying float vFacing;
            void main() {
                // Placed as the terrain places its relief (DEMTileRenderer applySphereRelief)
                vec3 p = position * (globeRadius + height * (height >= 0.0 ? rescaleSurface : rescaleDepth));
                vec4 world = modelMatrix * vec4(p, 1.0);
                vDir = position;
                vFacing = dot(normalize(position), normalize(cameraPosition - world.xyz));
                gl_Position = projectionMatrix * viewMatrix * world;
            }
        `,
        fragmentShader: /* glsl */ `
            ${BAND_GLSL}
            uniform sampler2D rampMap;
            uniform float rampRepeats;
            uniform float rampPhase;
            uniform float lineAlpha;
            varying vec3 vDir;
            varying float vFacing;
            void main() {
                // The near side only, fading towards its rim, and away from the poles (75° to 85°: the ramp's colours,
                // by longitude, all meet there in a small pinwheel)
                float polar = 1.0 - smoothstep(0.966, 0.996, abs(normalize(vDir).y));
                float a = lineAlpha * bandMask() * smoothstep(0.0, 0.2, vFacing) * polar;
                if (a < 0.004) discard;
                // The coastlines' colour at this longitude (rainbowCoast: mirrored periods drifting east)
                float x = fract(atan(vDir.x, vDir.z) / 6.2831853 * rampRepeats * 0.5 - rampPhase);
                gl_FragColor = vec4(texture2D(rampMap, vec2(1.0 - abs(2.0 * x - 1.0), 0.5)).rgb, a);
            }
        `,
        transparent: true,
        depthTest: false,
        depthWrite: false,
    })
);
mesh.name = 'web-globe-mesh';
mesh.frustumCulled = false;
// Over the terrain as rendered (drawn among the transparent at order 1, then SceneFactory's depth clear at 2), under
// the coastlines (their group's order, 100)
mesh.renderOrder = 2.6;
mesh.visible = false;
app.scene.add(mesh);

/**
 * The mesh's heights: GEBCO's at level 3 (the terrain's roots, always held), read through the terrain's own sampler
 * at each point's mosaic pixel (DemSample's rule). @returns {boolean} Whether every point has its height
 */
function readMeshHeights() {
    const dem = terrainLayer()?.renderer;
    const meta = dem?.metadata;
    if (!meta || !dem.sampleAtMosaic || !dem.tileSize) return false;
    const size = dem.tileSize * 2 ** MESH_LEVEL;
    const scale = size / meta.width;
    const offsetY = (size - meta.height * scale) / 2;
    const heights = mesh.geometry.attributes.height;
    const { lonLat, read } = mesh.geometry.userData;
    let missing = 0;
    for (let k = 0; k < heights.count; k++) {
        if (read[k]) continue;
        const col = ((((lonLat[k * 2] - meta.minX) / meta.resX) % meta.width) + meta.width) % meta.width;
        const row = Math.min(meta.height - 1, Math.max(0, (lonLat[k * 2 + 1] - meta.maxY) / meta.resY));
        const h = dem.sampleAtMosaic(col * scale, row * scale + offsetY, null, MESH_LEVEL);
        if (Number.isFinite(h)) {
            heights.array[k] = h;
            read[k] = 1;
        } else missing++;
    }
    heights.needsUpdate = true;
    return missing === 0;
}

/** The grid made, its heights read again each second until every one is in (the terrain's roots may still be coming) */
async function meshHeights() {
    const none = mesh.geometry;
    mesh.geometry = meshGeometry();
    none.dispose();
    for (let tries = 0; tries < 30 && !readMeshHeights(); tries++) await new Promise((r) => setTimeout(r, 1000));
    band.ready = true;
}

/** Where the band lies now: across and back every BAND_MS (eased at the globe's sides), by the clock */
function tickBand(dt) {
    const size = app.renderer.getDrawingBufferSize(bandSize);
    // The globe's radius on screen: GLOBE_SHARE of the height (the camera's distance is made so)
    const radius = (GLOBE_SHARE * size.y) / 2;
    band.centre.value.set(size.x / 2, size.y / 2);
    band.half.value = radius * BAND_SHARE;
    band.core.value = radius * BAND_SHARE * BAND_CORE;
    band.offset.value = -radius * Math.cos((2 * Math.PI * (Date.now() % BAND_MS)) / BAND_MS);
    // Shown while the terrain is (no card's layers), not in the Lines look, once the mesh has its heights
    const shown = band.ready && !wanted && look !== 'lines' ? 1 : 0;
    const step = dt / BAND_FADE_MS;
    band.strength.value = Math.max(0, Math.min(1, band.strength.value + (shown ? step : -step)));
    mesh.visible = band.strength.value > 0;
    // The mesh placed as the terrain's relief is now
    const relief = terrainLayer()?.renderer?._globeQuadtree?.material?.uniforms;
    if (relief?.globeRadius) {
        mesh.material.uniforms.globeRadius.value = relief.globeRadius.value;
        mesh.material.uniforms.rescaleSurface.value = relief.globeRescaleSurface.value;
        mesh.material.uniforms.rescaleDepth.value = relief.globeRescaleDepth.value;
    }
}
const bandSize = new THREE.Vector2();

/** The depth exaggeration of the moment: PULSE_MIN to PULSE_MAX and back every PULSE_MS, eased, by the clock */
function pulseRelief() {
    const phase = (Date.now() % PULSE_MS) / PULSE_MS;
    app.setDepthExaggeration(PULSE_MIN + ((PULSE_MAX - PULSE_MIN) * (1 - Math.cos(2 * Math.PI * phase))) / 2);
}

// ── What moves on its own, AMBIENT_FPS times a second ────────────────
// PRISM's loop draws every frame anything asks for, and on a globe turning on itself the terrain asks for two after
// nearly every commit of its quadtree (its nodes change as it turns): the screen's rate, up to 300 frames a second.
// Once the globe runs, those asks are left to its own pace, which draws what they wanted at its next step (begin);
// PRISM's own ask kept for a drag's frames
let loopRender = null;
let ambientAt = 0;
function tickAmbient(now) {
    if (!ready || document.hidden || now - ambientAt < 1000 / AMBIENT_FPS - 1) return;
    const dt = Math.min(now - ambientAt, 100);
    ambientAt = now;
    tickRotation(now, dt);
    tickMelon(now);
    tickCurrents(now);
    tickDrift(now);
    tickPelagia(now);
    pulseRelief();
    tickBand(dt);
    if (look !== 'dimmed') driftCoast();
    (loopRender ?? app.requestRender)(1);
}

window.addEventListener('message', (event) => {
    if (event.origin !== location.origin || !event.data?.prismGlobe) return;
    // A touch screen's lighter globe takes no card's layers (a tap fires a hover's events)
    if (event.data.prismGlobe === 'show') {
        if (!LIGHT) show(event.data.key ?? null, event.data.card ?? null);
    } else if (event.data.prismGlobe === 'look') setLook(event.data.look);
});

// ── The boot ─────────────────────────────────────────────────────────
PRISM.boot(
    {
        bundles: ['gebco'],
        entries: [
            // PRISM's HD coastlines (OpenStreetMap, tiles z3-z9: the coastlines bundle's second entry), each area at
            // the level the terrain draws there
            entry(
                COAST,
                'Coastlines HD',
                'coastlines',
                {
                    type: 'tiles',
                    path: LIGHT ? 'data/CoastlinesHD/light' : 'data/CoastlinesHD/tiles',
                    format: 'json-tiles',
                },
                {},
                0.9
            ),
        ],
        view: {
            currentProjection: 'spherical',
            elevationExaggerationSurface: EXAGGERATION,
            elevationExaggerationDepth: PULSE_MIN,
        },
    },
    {
        app,
        steps: {
            // The frames asked for: the boot's at once, then at the globe's own pace (tickAmbient)
            begin() {
                loopRender = app.requestRender;
                app.requestRender = (frames, ms) => {
                    if (!ready) loopRender(frames, ms);
                };
            },
            // The coastline in the ramp from its first tile, at one level for the whole globe (z3: no ground parts
            // from the terrain, whose finer mesh would ask for z4 and z5)
            scene() {
                rainbowCoast();
                app.layers.get(COAST)?.renderer?.setGroundParts?.(() => null);
            },
            // On the globe before the terrain asks for any tile
            terrain() {
                app.setProjection('spherical');
                vm.globe.setCentre(...HOME);
            },
            // Its coarse level once its pyramid is read (DemLayer sets Auto then), before it shows
            async running() {
                const layer = await until(() => terrainLayer()?.pyramid && terrainLayer());
                if (layer) layer.renderer._userZoom = TERRAIN_LEVEL;
                // Blue Marble on the terrain before it shows (Kaveh 2026-11-30, "Put NASA Blue Marble drapped on GEBCO
                // Bathy")
                const marble = await app.bundles.load('blueMarble', {
                    settings: { [BLUE_MARBLE]: { land_only: true } },
                });
                // Its deepest level, read by the drape at each plan (DrapeTiles: the layer's renderer.maxZoom)
                const drape = app.layers.get(marble?.[0]?.id)?.renderer;
                if (drape) drape.maxZoom = NASA_LEVEL;
            },
            loaded() {
                ready = true;
                // Where C2's dives start from and come back to
                REST.copy(app.userCamera.position);
                rainbowCoast();
                setLook(look);
                // Turning on itself from now, and the band once the mesh has its heights
                rotation.resumeAt = performance.now();
                meshHeights();
                if (wanted) show(wanted, wantedBox);
                if (window.parent !== window) window.parent.postMessage({ prismGlobe: 'ready' }, location.origin);
            },
        },
        frame: {
            input(now) {
                tickTurn(now);
                tickSpin(now);
                tickFades(now);
                tickRelief(now);
                tickAmbient(now);
            },
            // C4's flower into its render target, its window and dialog placed, before the frame is drawn
            draw: drawPelagia,
            busy: () => turn.active || !!spin || fades.length > 0,
            maxFps: MAX_FPS,
        },
        failed: (error) => console.error('The web globe did not start:', error),
    }
);
