/**
 * Layer contract (D3, K01–K09). Every type that creates layers passes the
 * conformance checks of tests/helpers/layer-conformance.mjs: methods (incl.
 * capabilities declared ⇔ implemented), pair (K01), add/remove (K03),
 * out-of-view (K06) and, for types that save themselves, save/restore (K04). The checks themselves are proven on a probe layer and
 * on one broken variant per check.
 */
import { test, expect } from '@playwright/test';
import { APP_BASE } from '../helpers/app-base.mjs';
import { BOX, OGC_DATASETS, routeOgc } from '../helpers/ogc-fixtures.mjs';
import { TRACK_DATASETS, routeTracks } from '../helpers/track-fixtures.mjs';
import { VECTOR_DATASETS } from '../helpers/vector-fixtures.mjs';
import { LOCAL_FIELD } from '../helpers/field-fixtures.mjs';
import { CURRENTS } from '../helpers/currents-fixtures.mjs';
import { COASTLINE_DATASETS, routeCoastlines } from '../helpers/coastline-fixtures.mjs';
import { VOLUME_DATASETS } from '../helpers/volume-fixtures.mjs';
import { TS_DATASETS, routeStations } from '../helpers/ts-fixtures.mjs';
import { DEM_DATASETS, MOSAIC_SOURCES, routeDems } from '../helpers/dem-fixtures.mjs';
import { PARTICLE_DATASETS, routeParticles } from '../helpers/particle-fixtures.mjs';
import { importsFor } from '../../tools/import-map.mjs';

const HARNESS_URL = `${APP_BASE}/tests/unit/__layer-contract-harness.html`;
const IMPORTS = importsFor('../../');

/**
 * Types that create layers → two sample datasets (a, b) and a view box
 * holding both (`frame`: the checks' camera, for data too small for the
 * default one; `exaggeration`: the host's, for data too thin at 1×;
 * `worldwide`: the data covers the world, no view misses it; `settleMs`:
 * how long frames may take to settle, for heavy geometry).
 */
// WFS feature types are vector features, WCS coverages 2-D fields: a from
// the fake OGC server, b a local import.
const { wfs, wcs, ...OGC_LAYERS } = OGC_DATASETS;
const FIXTURES = {
    ...OGC_LAYERS,
    ...TRACK_DATASETS,
    ...COASTLINE_DATASETS,
    'vector-features': { a: wfs.a, b: VECTOR_DATASETS['vector-features'].b },
    '2d-field': { a: wcs.a, b: LOCAL_FIELD },
    'vector-field': CURRENTS,
    ...VOLUME_DATASETS,
    ...TS_DATASETS,
    ...DEM_DATASETS,
    ...MOSAIC_SOURCES,
    ...PARTICLE_DATASETS,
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

/** Register probe types `probe-<flaw>` whose layer is broken in one way. */
async function registerProbes(page) {
    await page.evaluate(async () => {
        const THREE = await import('three');
        const { typeRegistry } = await import('../../src/types/TypeRegistry.js');
        const { Dataset } = await import('../../src/project/Dataset.js');
        const conf = await import('../helpers/layer-conformance.mjs');
        const shared = {};

        class ProbeLayer {
            constructor(dataset, host, flaw) {
                const { lon, lat } = dataset.dataMetadata.bounds;
                this.bounds = { west: lon[0], east: lon[1], south: lat[0], north: lat[1] };
                this.flaw = flaw;
                this.scene = host.scene;
                this.shown = true;
                this.inView = false;
                this.planar = true;
                if (flaw === 'shared' && shared.mesh) {
                    this.mesh = shared.mesh;
                } else {
                    this.mesh = new THREE.Mesh(
                        new THREE.PlaneGeometry(1, 1),
                        new THREE.MeshBasicMaterial({ color: 0xff6600, transparent: true, side: THREE.DoubleSide })
                    );
                    this.mesh.rotation.x = -Math.PI / 2;
                    this.scene.add(this.mesh);
                    if (flaw === 'shared') shared.mesh = this.mesh;
                }
                if (flaw === 'undeclared') this.setProgress = () => {};
                if (flaw === 'missing') this.setRenderOrder = null;
            }
            setVisible(v) {
                this.shown = !!v;
                this._apply();
            }
            setProjection(mode) {
                this.planar = mode === 'planar';
                this._apply();
            }
            setViewport(view) {
                const b = this.bounds;
                let [w, e, s, n] = [
                    Math.max(b.west, view.lonMin),
                    Math.min(b.east, view.lonMax),
                    Math.max(b.south, view.latMin),
                    Math.min(b.north, view.latMax),
                ];
                this.inView = e > w && n > s;
                if (this.flaw === 'unclipped') {
                    [w, e, s, n] = [b.west, b.east, b.south, b.north];
                    this.inView = true;
                }
                if (this.inView) {
                    const lonR = view.lonMax - view.lonMin;
                    const latR = view.latMax - view.latMin;
                    this.mesh.position.set(
                        (((w + e) / 2 - view.lonMin) / lonR - 0.5) * view.scaleX,
                        0,
                        ((view.latMax - (s + n) / 2) / latR - 0.5) * view.scaleZ
                    );
                    this.mesh.scale.set(((e - w) / lonR) * view.scaleX, ((n - s) / latR) * view.scaleZ, 1);
                }
                this._apply();
            }
            setExaggeration() {}
            setOpacity(v) {
                this.mesh.material.opacity = v;
            }
            setRenderOrder(order) {
                this.mesh.renderOrder = order;
            }
            getBounds() {
                return { ...this.bounds };
            }
            dispose() {
                this.scene.remove(this.mesh);
                if (this.flaw !== 'leak') this.mesh.geometry.dispose();
                this.mesh.material.dispose();
            }
            _apply() {
                this.mesh.visible = this.shown && this.inView && this.planar;
            }
        }

        const planar = { value: 'planar', label: 'Planar' };
        const spherical = { value: 'spherical', label: 'Spherical' };
        const flaws = ['none', 'leak', 'shared', 'unclipped', 'undeclared', 'overdeclared', 'missing', 'planar'];
        for (const flaw of flaws) {
            typeRegistry.register({
                id: `probe-${flaw}`,
                label: `Probe (${flaw})`,
                // 'planar': a type that registers no globe projection
                projections: flaw === 'planar' ? [planar] : [planar, spherical],
                createLayer: (dataset, host) => new ProbeLayer(dataset, host, flaw),
                ...(flaw === 'overdeclared' ? { supportsTimeline: true } : {}),
            });
        }
        const at = { a: [2, 12], b: [20, 30] };
        window.T = {
            conf,
            h: conf.createHarness(),
            box: [0, 32, 36, 50],
            ds: (flaw, which) =>
                new Dataset({
                    name: `${flaw} ${which}`,
                    dataSpec: `probe-${flaw}`,
                    dataMetadata: { bounds: { lon: at[which], lat: [40, 46], depth: [0, 0] } },
                }),
        };
    });
}

test('a conforming probe layer passes every check', async ({ page }) => {
    await registerProbes(page);
    const r = await page.evaluate(async () => {
        const { conf, h, box, ds } = window.T;
        return {
            methods: conf.checkMethods(h, ds('none', 'a')),
            pair: await conf.checkPair(h, ds('none', 'a'), ds('none', 'b'), box),
            addRemove: await conf.checkAddRemove(h, ds('none', 'a'), box),
            outOfView: await conf.checkOutOfView(h, ds('none', 'a'), box),
        };
    });
    expect(r).toEqual({ methods: [], pair: [], addRemove: [], outOfView: [] });
});

test('each check catches the probe broken for it', async ({ page }) => {
    await registerProbes(page);
    const r = await page.evaluate(async () => {
        const { conf, h, box, ds } = window.T;
        return {
            missing: conf.checkMethods(h, ds('missing', 'a')),
            undeclared: conf.checkMethods(h, ds('undeclared', 'a')),
            overdeclared: conf.checkMethods(h, ds('overdeclared', 'a')),
            shared: await conf.checkPair(h, ds('shared', 'a'), ds('shared', 'b'), box),
            leak: await conf.checkAddRemove(h, ds('leak', 'a'), box),
            unclipped: await conf.checkOutOfView(h, ds('unclipped', 'a'), box),
        };
    });
    expect(r.missing).toEqual(['missing setRenderOrder()']);
    expect(r.undeclared).toEqual(['implements setProgress without declaring supportsTimeline']);
    expect(r.overdeclared).toEqual(['declares timeline but lacks some of setProgress']);
    expect(r.shared).toContain('restyling and hiding one layer changed the other');
    expect(r.leak[0]).toMatch(/^after removal: geometries \d+ → \d+$/);
    expect(r.unclipped.length).toBeGreaterThan(0);
    expect(r.unclipped.every((p) => /drawn/.test(p))).toBe(true);
});

test('a layer shows only while its eye is on, in the projections its type registers', async ({ page }) => {
    await registerProbes(page);
    const r = await page.evaluate(async () => {
        const { LayerList } = await import('../../src/layers/LayerList.js');
        const { h, ds } = window.T;
        const list = new LayerList(h.host);
        const datasets = [ds('none', 'a'), ds('planar', 'b')];
        const layers = datasets.map((d) => list.create(d));
        const shown = () => layers.map((l) => l.shown);
        const eye = (i, visible) => {
            datasets[i].visualization.visible = visible; // as Dataset.setVisible
            return list.setVisible(datasets[i].id, visible);
        };
        const out = { planar: shown() };
        h.state.projection = 'spherical';
        list.setProjection('spherical');
        out.spherical = shown();
        eye(0, false);
        eye(1, true);
        out.toggledOnGlobe = shown();
        h.state.projection = 'planar';
        list.setProjection('planar');
        out.back = shown();
        out.noLayer = list.setVisible('no-such-dataset', true);
        list.clear();
        return out;
    });
    expect(r).toEqual({
        planar: [true, true],
        spherical: [true, false],
        toggledOnGlobe: [false, false],
        back: [false, true],
        noLayer: false,
    });
});

test('every type that creates layers has conformance fixtures', async ({ page }) => {
    const ids = await page.evaluate(async () => {
        await import('../../src/project/Dataset.js');
        await import('../../src/modules/tropical-signals/index.js');
        await import('../../plugins/metacube/index.js');
        const { typeRegistry } = await import('../../src/types/TypeRegistry.js');
        return typeRegistry
            .all()
            .filter((t) => t.createLayer)
            .map((t) => t.id)
            .sort();
    });
    expect(ids).toEqual(Object.keys(FIXTURES).sort());
});

for (const [typeId, fx] of Object.entries(FIXTURES)) {
    test(`${typeId} layers conform`, async ({ page }) => {
        await routeOgc(page);
        await routeTracks(page);
        await routeCoastlines(page);
        await routeStations(page);
        await routeDems(page);
        await routeParticles(page);
        const r = await page.evaluate(
            async ({ fx, box }) => {
                const { Dataset } = await import('../../src/project/Dataset.js');
                // Types of the modules register themselves
                await import('../../src/modules/tropical-signals/index.js');
                const conf = await import('../helpers/layer-conformance.mjs');
                const h = conf.createHarness();
                if (fx.frame) h.frame = fx.frame;
                if (fx.exaggeration) h.host.exaggeration = () => fx.exaggeration;
                if (fx.settleMs) h.settleMs = fx.settleMs;
                const ds = (o) => new Dataset(structuredClone(o));
                // A layer without a surface of its own (a terrain mosaic's source) draws nothing: no pair or view to
                // compare, nothing drawn before and after
                const draws = fx.ownSurface !== false;
                return {
                    methods: [...conf.checkMethods(h, ds(fx.a)), ...conf.checkMethods(h, ds(fx.b))],
                    pair: draws ? await conf.checkPair(h, ds(fx.a), ds(fx.b), box) : [],
                    addRemove: await conf.checkAddRemove(h, ds(fx.a), box, { draws }),
                    outOfView: draws ? await conf.checkOutOfView(h, ds(fx.a), box, { worldwide: fx.worldwide }) : [],
                    saveRestore: await conf.checkSaveRestore(h, ds(fx.b), box, { draws }),
                };
            },
            { fx, box: BOX }
        );
        expect(r).toEqual({ methods: [], pair: [], addRemove: [], outOfView: [], saveRestore: [] });
    });
}
