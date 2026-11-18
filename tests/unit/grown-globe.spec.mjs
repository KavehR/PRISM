/**
 * What a globe layer needs on the grown globe (src/layers/grownGlobe.js, Digging the Globe phase 4): its lift and
 * relief over the growth k (Kaveh 2026-11-15, "Like the plane"), volumes and earthquakes at true Earth depths until
 * the plane's scale is the shallower (Kaveh 2026-11-16, "Like the plane"), and the cut at the globe's data viewport
 * box (Kaveh 2026-11-16, "Inside the box only"): the box test, across 180° and for a polar cap, and the cut in the
 * shaders drawn for real: a built-in material, a shader material and a fat line, each discarded outside the box and
 * whole inside it, nothing cut on the plane.
 */
import { test, expect } from '@playwright/test';
import { APP_BASE } from '../helpers/app-base.mjs';
import { importsFor } from '../../tools/import-map.mjs';

const HARNESS_URL = `${APP_BASE}/tests/unit/__grown-globe-harness.html`;
const IMPORTS = importsFor('../../');

test.beforeEach(async ({ page }) => {
    await page.route(HARNESS_URL, (route) =>
        route.fulfill({
            contentType: 'text/html',
            body: `<!doctype html><meta charset="utf-8"><script type="importmap">${JSON.stringify({ imports: IMPORTS })}</script>`,
        })
    );
    await page.goto(HARNESS_URL);
});

test('a radius grown k times keeps its lift over k; volumes and earthquakes at true depths until the plane is shallower', async ({
    page,
}) => {
    const r = await page.evaluate(async () => {
        const { grownRadius, globePerMetre } = await import('../../src/layers/grownGlobe.js');
        const { WORLD_Y_PER_METER, EARTH_RADIUS_KM } = await import('../../src/utils/CoordinateTransforms.js');
        const k = 28.6;
        // UU-P07's 2815 km at its own depth exaggeration 7 and at the default 40×
        const depth = (kk, exag) => 2815000 * globePerMetre(kk, exag);
        return {
            unchanged: grownRadius(1.02, 1),
            grown: grownRadius(1.02, k),
            below: grownRadius(0.9, 2),
            // The lift in the user's frame (W grows the globe k times): the world view's
            userLift: (grownRadius(1.015, k) - 1) * k,
            trueAtWorld: depth(1, 7) * EARTH_RADIUS_KM * 1000,
            planeAtDeepest: depth(k, 7) * k,
            plane: 2815000 * WORLD_Y_PER_METER * 7,
            // At 40×: true proportions until k ≈ 21, then the plane's
            at40: [1, 10, 21, 22, 28.6].map((kk) => +(depth(kk, 40) * kk).toFixed(4)),
            plane40: +(2815000 * WORLD_Y_PER_METER * 40).toFixed(4),
            trueDepth: 2815 / EARTH_RADIUS_KM,
        };
    });
    expect(r.unchanged).toBe(1.02);
    expect(r.grown).toBeCloseTo(1 + 0.02 / 28.6, 12);
    expect(r.below).toBeCloseTo(0.95, 12);
    expect(r.userLift).toBeCloseTo(0.015, 12);
    // At the world view the shell keeps true Earth proportions (the plane's 7× would reach 3.7 times deeper)
    expect(r.trueAtWorld).toBeCloseTo(2815000, 3);
    // At the deepest zoom the plane's depth, as it draws it
    expect(r.planeAtDeepest).toBeCloseTo(r.plane, 10);
    // 40×: true (0.442 of the radius, × k on screen) while shallower than the plane's 9.38, then the plane's
    expect(r.at40[0]).toBeCloseTo(r.trueDepth, 4);
    expect(r.at40[1]).toBeCloseTo(r.trueDepth * 10, 3);
    expect(r.at40[2]).toBeCloseTo(r.trueDepth * 21, 3);
    expect(r.at40[3]).toBe(r.plane40);
    expect(r.at40[4]).toBe(r.plane40);
});

test('the box test: inside, outside, across 180° (west past east), a polar cap of every longitude, the whole globe; from a point of the globe', async ({
    page,
}) => {
    const r = await page.evaluate(async () => {
        const { inGlobeBox, inGlobeBoxAt, wholeGlobe, boxCentre } = await import('../../src/layers/grownGlobe.js');
        const { lonLatToSphere } = await import('../../src/utils/CoordinateTransforms.js');
        const box = { west: 0, east: 20, south: 0, north: 20 };
        const across = { west: 170, east: -170, south: -10, north: 10 };
        const cap = { west: -180, east: 180, south: 70, north: 90 };
        const at = (b, lon, lat, rr = 1.003) => inGlobeBoxAt(b, ...lonLatToSphere(lon, lat, rr));
        return {
            box: [inGlobeBox(box, 10, 10), inGlobeBox(box, 25, 10), inGlobeBox(box, 10, -1), inGlobeBox(box, 370, 10)],
            across: [
                inGlobeBox(across, 175, 0),
                inGlobeBox(across, -175, 0),
                inGlobeBox(across, 180, 0),
                inGlobeBox(across, 160, 0),
            ],
            cap: [inGlobeBox(cap, -120, 80), inGlobeBox(cap, 60, 89.9), inGlobeBox(cap, 0, 60)],
            none: inGlobeBox(null, 123, -45),
            points: [at(box, 10, 10), at(box, 10, 30), at(across, 179, 5), at(across, 150, 5), at(cap, 33, 75, 0.95)],
            whole: [wholeGlobe(null), wholeGlobe({ west: -180, east: 180, south: -90, north: 90 }), wholeGlobe(cap)],
            centres: [boxCentre(box), boxCentre(across)],
        };
    });
    expect(r.box).toEqual([true, false, false, true]);
    expect(r.across).toEqual([true, true, true, false]);
    expect(r.cap).toEqual([true, true, false]);
    expect(r.none).toBe(true);
    expect(r.points).toEqual([true, false, true, false, true]);
    expect(r.whole).toEqual([true, true, false]);
    expect(r.centres[0]).toEqual({ lon: 10, lat: 10 });
    expect(r.centres[1].lon).toBeCloseTo(180, 9);
});

test('a call throttled: the first at once, one last after a burst, none after cancel', async ({ page }) => {
    const r = await page.evaluate(async () => {
        const { throttled } = await import('../../src/layers/grownGlobe.js');
        const sleep = (ms) => new Promise((d) => setTimeout(d, ms));
        let calls = 0;
        const t = throttled(() => calls++, 50);
        t();
        const first = calls;
        for (let i = 0; i < 10; i++) t();
        const during = calls;
        await sleep(120);
        const after = calls;
        t(); // more than 50 ms since the last: at once
        const again = calls;
        t();
        t.cancel();
        await sleep(120);
        return { first, during, after, again, cancelled: calls };
    });
    expect(r).toEqual({ first: 1, during: 1, after: 2, again: 3, cancelled: 3 });
});

test('the cut drawn: a built-in material, a shader material and a fat line keep their fragments inside the box, lose them outside, across 180° too; nothing cut on the plane', async ({
    page,
}) => {
    const r = await page.evaluate(async () => {
        const THREE = await import('three');
        const { LineMaterial } = await import('three/addons/lines/LineMaterial.js');
        const { LineSegments2 } = await import('three/addons/lines/LineSegments2.js');
        const { LineSegmentsGeometry } = await import('three/addons/lines/LineSegmentsGeometry.js');
        const { GlobeBoxClip, FAT_LINE_POINT } = await import('../../src/layers/grownGlobe.js');
        const { lonLatToSphere } = await import('../../src/utils/CoordinateTransforms.js');
        const size = 256;
        const canvas = document.createElement('canvas');
        canvas.width = canvas.height = size;
        const renderer = new THREE.WebGLRenderer({ canvas, preserveDrawingBuffer: true });
        renderer.setPixelRatio(1);
        renderer.setSize(size, size, false);
        renderer.setClearColor(0x000000, 1);
        const gl = renderer.getContext();
        const scene = new THREE.Scene();
        /** A camera looking at (lon, lat) from outside the globe */
        const camera = new THREE.PerspectiveCamera(40, 1, 0.01, 10);
        const look = (lon, lat) => {
            camera.position.fromArray(lonLatToSphere(lon, lat, 2.2));
            camera.up.set(0, 1, 0);
            camera.lookAt(0, 0, 0);
            camera.updateMatrixWorld();
        };
        const sphere = (lon, lat) => new THREE.Vector3(...lonLatToSphere(lon, lat, 1.002));
        /** The red at a point of the globe, as drawn */
        const redAt = (p) => {
            const v = p.clone().project(camera);
            const x = Math.round((v.x * 0.5 + 0.5) * size);
            const y = Math.round((v.y * 0.5 + 0.5) * size);
            const px = new Uint8Array(4);
            gl.readPixels(x, y, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
            return px[0];
        };
        const clip = new GlobeBoxClip();
        const box = { west: 0, east: 20, south: 0, north: 20 };
        const inside = sphere(10, 10);
        const outside = sphere(26, 10);

        // Built-in points, and a shader material's points (its `position`)
        const pointsAt = (material) => {
            const g = new THREE.BufferGeometry().setFromPoints([inside, outside]);
            return new THREE.Points(g, clip.patch(material));
        };
        const builtIn = pointsAt(new THREE.PointsMaterial({ color: 0xff0000, size: 9, sizeAttenuation: false }));
        const shader = pointsAt(
            new THREE.ShaderMaterial({
                vertexShader:
                    'void main() { gl_PointSize = 9.0; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
                fragmentShader: 'void main() { gl_FragColor = vec4(1.0, 0.0, 0.0, 1.0); }',
            })
        );
        // A fat line from inside the box to outside it
        const lineGeometry = new LineSegmentsGeometry().setPositions([...inside.toArray(), ...outside.toArray()]);
        const lineMaterial = new LineMaterial({ color: 0xff0000, linewidth: 7 });
        lineMaterial.resolution.set(size, size);
        const fat = new LineSegments2(lineGeometry, clip.patch(lineMaterial, FAT_LINE_POINT));
        const draw = (object, b, onGlobe) => {
            clip.set(b, onGlobe);
            scene.clear();
            scene.add(object);
            renderer.render(scene, camera);
        };
        const out = {};
        look(13, 10);
        for (const [name, object] of [
            ['builtIn', builtIn],
            ['shader', shader],
        ]) {
            draw(object, box, true);
            out[name] = { inside: redAt(inside), outside: redAt(outside) };
            draw(object, box, false); // the plane: nothing cut
            out[name].plane = redAt(outside);
        }
        draw(fat, box, true);
        // Along the line: 15°E inside, 23°E past the box's east edge
        out.fat = { inside: redAt(sphere(15, 10)), outside: redAt(sphere(23, 10)) };
        draw(fat, null, true); // no box: the whole line
        out.fat.whole = redAt(sphere(23, 10));

        // Across 180°: 175°E and 175°W in, 160°E out
        const across = { west: 170, east: -170, south: -10, north: 10 };
        const crossing = new THREE.Points(
            new THREE.BufferGeometry().setFromPoints([sphere(175, 0), sphere(-175, 0), sphere(160, 0)]),
            builtIn.material
        );
        look(175, 0);
        draw(crossing, across, true);
        out.across = [redAt(sphere(175, 0)), redAt(sphere(-175, 0)), redAt(sphere(160, 0))];
        return { ...out, cutting: clip.cutting };
    });
    for (const name of ['builtIn', 'shader']) {
        expect(r[name].inside, `${name} inside`).toBeGreaterThan(200);
        expect(r[name].outside, `${name} outside`).toBe(0);
        expect(r[name].plane, `${name} on the plane`).toBeGreaterThan(200);
    }
    expect(r.fat.inside).toBeGreaterThan(200);
    expect(r.fat.outside).toBe(0);
    expect(r.fat.whole).toBeGreaterThan(200);
    expect(r.across[0]).toBeGreaterThan(200);
    expect(r.across[1]).toBeGreaterThan(200);
    expect(r.across[2]).toBe(0);
    expect(r.cutting).toEqual({ west: 170, east: -170, south: -10, north: 10 });
});
