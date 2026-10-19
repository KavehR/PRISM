/**
 * The shared volume engine (VolumeRenderer slots): each slot draws in its
 * own projection while its eye is on — on the globe too, every visible one —
 * takes its camera uniforms from the camera that draws it, and frees its GPU
 * objects when removed (the shared geometries with the last slot).
 */
import { test, expect } from '@playwright/test';
import { APP_BASE } from '../helpers/app-base.mjs';

const HARNESS_URL = `${APP_BASE}/tests/unit/__volume-engine-harness.html`;
const IMPORTS = {
    three: '../../libs/three.js-master/build/three.module.min.js',
    'three/addons/': '../../libs/three.js-master/examples/jsm/',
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

/** In the page: an engine, a renderer and two 4³ volumes of value 0.5. */
async function setup(page) {
    await page.evaluate(async () => {
        const THREE = await import('three');
        // The pages' modules: the seismology module's volume effect is in the shaders
        await import('../../src/modules/seismology/index.js');
        const { VolumeRenderer } = await import('../../src/rendering/renderers/VolumeRenderer.js');
        const scene = new THREE.Scene();
        const renderer = new THREE.WebGLRenderer({ antialias: false, alpha: true });
        renderer.setSize(64, 64, false);
        const target = new THREE.WebGLRenderTarget(64, 64);
        const engine = new VolumeRenderer(scene, { projection: 'planar' });
        engine.init();
        const ramp = new Uint8Array(256 * 4).fill(255);
        const gradient = new THREE.DataTexture(ramp, 256, 1, THREE.RGBAFormat);
        gradient.needsUpdate = true;
        const volume = () => VolumeRenderer._create3DTexture(new Float32Array(64).fill(0.5), 4, 4, 4);
        const textures = [gradient];
        const slot = (id) => {
            const planarTex = volume();
            textures.push(planarTex);
            const s = engine.registerDataset(id, {
                planarTex,
                gradientTex: gradient,
                altBounds: { topM: 0, bottomM: -1000 },
            });
            s.meshPlanar.scale.set(1, 1, 0.5);
            return s;
        };
        const pixels = new Uint8Array(64 * 64 * 4);
        const render = (camera) => {
            renderer.setRenderTarget(target);
            renderer.setClearColor(0x000000, 0);
            renderer.clear();
            renderer.render(scene, camera);
            renderer.readRenderTargetPixels(target, 0, 0, 64, 64, pixels);
            renderer.setRenderTarget(null);
            let lit = 0;
            for (let i = 3; i < pixels.length; i += 4) if (pixels[i]) lit++;
            return lit;
        };
        const top = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 100);
        top.position.set(0, 10, 0);
        top.lookAt(0, 0, 0);
        const persp = new THREE.PerspectiveCamera(45, 1, 0.1, 100);
        persp.position.set(2, 3, 4);
        persp.lookAt(0, 0, 0);
        window.T = { THREE, engine, renderer, slot, render, top, persp, textures };
    });
}

test('every visible slot draws on the globe', async ({ page }) => {
    await setup(page);
    const out = await page.evaluate(() => {
        const { engine, slot } = window.T;
        const a = slot('a');
        const b = slot('b');
        const shown = () => ({
            a: [a.meshPlanar.visible, a.meshSpherical.visible],
            b: [b.meshPlanar.visible, b.meshSpherical.visible],
        });
        const planar = shown();
        engine.setProjection('spherical');
        const globe = shown();
        engine.setSlotProjection('b', 'planar');
        const bPlanar = shown();
        engine.setSlotProjection('b', 'spherical');
        engine.setDatasetVisible('b', false);
        const bHidden = shown();
        engine.setProjection('planar');
        const back = shown();
        return { planar, globe, bPlanar, bHidden, back };
    });
    expect(out.planar).toEqual({ a: [true, false], b: [true, false] });
    expect(out.globe).toEqual({ a: [false, true], b: [false, true] });
    expect(out.bPlanar).toEqual({ a: [false, true], b: [true, false] });
    expect(out.bHidden).toEqual({ a: [false, true], b: [false, false] });
    expect(out.back).toEqual({ a: [true, false], b: [false, false] });
});

test('a slot takes its camera uniforms from the camera drawing it', async ({ page }) => {
    await setup(page);
    const out = await page.evaluate(() => {
        const { slot, render, top, persp } = window.T;
        const s = slot('a');
        const read = () => {
            const u = s.materialPlanar.uniforms;
            return {
                pos: u.cameraPos.value.toArray(),
                dir: u.cameraDirection.value.toArray().map((v) => +v.toFixed(3) + 0), // no −0
                ortho: u.isOrthographic.value,
                backSide: s.materialPlanar.side === 1, // THREE.BackSide
                model: u.modelMatrix.value.equals(s.meshPlanar.matrixWorld),
            };
        };
        const litTop = render(top);
        const fromTop = read();
        render(persp);
        const fromPersp = read();
        return { litTop, fromTop, fromPersp, perspPos: persp.position.toArray() };
    });
    expect(out.litTop).toBeGreaterThan(0);
    expect(out.fromTop).toEqual({ pos: [0, 10, 0], dir: [0, -1, 0], ortho: true, backSide: true, model: true });
    expect(out.fromPersp.pos).toEqual(out.perspPos);
    expect(out.fromPersp.ortho).toBe(false);
    expect(out.fromPersp.backSide).toBe(false);
});

test('removing the slots frees their GPU objects', async ({ page }) => {
    await setup(page);
    const out = await page.evaluate(async () => {
        const { engine, renderer, slot, render, top, textures } = window.T;
        const memory = () => ({ ...renderer.info.memory, programs: renderer.info.programs.length });
        render(top);
        const base = memory();
        slot('a');
        slot('b');
        // An effect's own GPU objects too (the earthquake shells' quake texture)
        const { setQuakes } = await import('../../src/modules/seismology/shockwave.js');
        for (const id of ['a', 'b']) {
            for (const u of engine.slotEffectUniforms(id, 'seismic-shockwave')) {
                setQuakes(u, new Float32Array([0.5, 0.5, 0.5, 5.9]), 1);
            }
        }
        render(top);
        const drawn = memory();
        engine.unregisterDataset('a');
        engine.unregisterDataset('b');
        for (const t of textures) t.dispose();
        render(top);
        return { base, drawn, after: memory() };
    });
    expect(out.drawn.geometries).toBeGreaterThan(out.base.geometries);
    expect(out.after).toEqual(out.base);
});
