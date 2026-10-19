/**
 * Volume effects (H09): a module adds its GLSL to the volume shaders through
 * the type registry — one copy, flat and globe, behind the effect's define —
 * and a volume takes the effect's define and uniforms only once the effect
 * is used there. The seismology module's earthquake shells are one: they
 * compile in both projections and whiten the samples they pass through.
 */
import { test, expect } from '@playwright/test';
import { APP_BASE } from '../helpers/app-base.mjs';

const HARNESS_URL = `${APP_BASE}/tests/unit/__volume-effects-harness.html`;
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

test('a module effect is in the shaders once and on a volume only where used', async ({ page }) => {
    const r = await page.evaluate(async () => {
        const THREE = await import('three');
        const { SHOCKWAVE_EFFECT } = await import('../../src/modules/seismology/index.js');
        const { setQuakes } = await import('../../src/modules/seismology/shockwave.js');
        const { typeRegistry } = await import('../../src/types/TypeRegistry.js');
        const { VolumeRenderer } = await import('../../src/rendering/renderers/VolumeRenderer.js');
        // The registry refuses an effect without GLSL, and a second one under an id taken
        const refused = [];
        for (const def of [
            { id: 'probe', apply: 'probe', uniforms: () => ({}) },
            typeRegistry.volumeEffect(SHOCKWAVE_EFFECT),
        ]) {
            try {
                typeRegistry.registerVolumeEffect(def);
            } catch {
                refused.push(def.id);
            }
        }

        const scene = new THREE.Scene();
        const renderer = new THREE.WebGLRenderer({ antialias: false, alpha: true });
        renderer.setSize(64, 64, false);
        let shaderErrors = 0;
        renderer.debug.onShaderError = () => shaderErrors++;
        const target = new THREE.WebGLRenderTarget(64, 64);
        const engine = new VolumeRenderer(scene, { projection: 'planar' });
        engine.init();
        // A blue ramp: white is the shells'
        const ramp = new Uint8Array(256 * 4);
        for (let i = 0; i < 256; i++) ramp.set([0, 0, 255, 255], i * 4);
        const gradient = new THREE.DataTexture(ramp, 256, 1, THREE.RGBAFormat);
        gradient.needsUpdate = true;
        // 8³, its inner 4³ drawn (the shells fade out at a volume's faces)
        const values = new Float32Array(512);
        const inner = (i) => i >= 2 && i <= 5;
        for (let z = 0; z < 8; z++)
            for (let y = 0; y < 8; y++)
                for (let x = 0; x < 8; x++) if (inner(x) && inner(y) && inner(z)) values[z * 64 + y * 8 + x] = 0.5;
        const slot = (id) => {
            const s = engine.registerDataset(id, {
                planarTex: VolumeRenderer._create3DTexture(values, 8, 8, 8),
                gradientTex: gradient,
                altBounds: { topM: 0, bottomM: -1000 },
            });
            s.meshPlanar.scale.set(1, 1, 0.5);
            for (const mat of [s.materialPlanar, s.materialSpherical]) mat.uniforms.rangeMin.value = 0.25;
            return s;
        };
        const top = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 100);
        top.position.set(0, 10, 0);
        top.lookAt(0, 0, 0);
        const pixels = new Uint8Array(64 * 64 * 4);
        // The pixels drawn, and the white ones
        const render = () => {
            renderer.setRenderTarget(target);
            renderer.setClearColor(0x000000, 0);
            renderer.clear();
            renderer.render(scene, top);
            renderer.readRenderTargetPixels(target, 0, 0, 64, 64, pixels);
            renderer.setRenderTarget(null);
            let lit = 0;
            let white = 0;
            for (let i = 0; i < pixels.length; i += 4) {
                if (pixels[i + 3]) lit++;
                if (pixels[i] > 128) white++;
            }
            return { lit, white };
        };
        const DEFINE = 'VOLUME_EFFECT_SEISMIC_SHOCKWAVE';
        const has = (s) => ({
            define: [s.materialPlanar, s.materialSpherical].map((m) => DEFINE in m.defines),
            uniforms: [s.materialPlanar, s.materialSpherical].map((m) => 'quakeCount' in m.uniforms),
        });
        const copies = (s) =>
            [s.materialPlanar, s.materialSpherical].map((m) => m.fragmentShader.split('vec4 quakeFlash(').length - 1);

        const a = slot('a');
        const b = slot('b');
        engine.setDatasetVisible('b', false);
        const before = { a: has(a), drawn: render() };
        // b never uses it; a does, with a fresh M9 shell crossing its top
        const unused = engine.slotEffectUniforms('b', SHOCKWAVE_EFFECT, false);
        const sets = engine.slotEffectUniforms('a', SHOCKWAVE_EFFECT);
        for (const u of sets) setQuakes(u, new Float32Array([0.5, 0.5, 0.5, 9.096]), 1);
        const shells = render();
        for (const u of sets) u.quakeCount.value = 0;
        const none = render();
        // The globe's shader with the effect on
        engine.setProjection('spherical');
        render();
        return {
            refused,
            copies: copies(a),
            before,
            unused: unused.length,
            b: has(b),
            a: has(a),
            sets:
                sets.length === 2 && sets[0] === a.materialPlanar.uniforms && sets[1] === a.materialSpherical.uniforms,
            shells,
            none,
            shaderErrors,
            runnable: renderer.info.programs.every((p) => p.diagnostics?.runnable !== false),
        };
    });
    expect(r.refused).toEqual(['probe', 'seismic-shockwave']);
    // One copy in each shader (flat, globe)
    expect(r.copies).toEqual([1, 1]);
    expect(r.before.a).toEqual({ define: [false, false], uniforms: [false, false] });
    expect(r.before.drawn.lit).toBeGreaterThan(0);
    expect(r.before.drawn.white).toBe(0);
    expect(r.unused).toBe(0);
    expect(r.b).toEqual({ define: [false, false], uniforms: [false, false] });
    expect(r.a).toEqual({ define: [true, true], uniforms: [true, true] });
    expect(r.sets).toBe(true);
    expect(r.shells.white).toBeGreaterThan(0);
    expect(r.none).toEqual(r.before.drawn);
    expect(r.shaderErrors).toBe(0);
    expect(r.runnable).toBe(true);
});
