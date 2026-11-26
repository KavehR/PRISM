/**
 * H12/H04 regression: the scene frame (world Y per metre, stacking offsets,
 * legacy planar Y slots, globe radii, viewport grid, depth convention) lives
 * in one module with the values the renderers hand-placed before, and
 * prism-app's APP facades and live layers read it.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { test, expect } from '../fixtures/prism-app.fixture.mjs';
import * as frame from '../../src/utils/CoordinateTransforms.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

function jsFiles(dir) {
    return fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true }).flatMap((e) => {
        const rel = `${dir}/${e.name}`;
        if (e.isDirectory()) return jsFiles(rel);
        return e.name.endsWith('.js') ? [rel] : [];
    });
}

test('frame constants keep their values', () => {
    expect(frame.WORLD_Y_PER_METER).toBe(0.5 / 6_000_000);
    expect(frame.metersToWorldY(-5000)).toBe(-5000 * frame.WORLD_Y_PER_METER);
    expect(frame.metersToWorldY(undefined)).toBe(0);
    expect(frame.GLOBE_Y_PER_METER).toBe(frame.WORLD_Y_PER_METER);
    expect(frame.STACK_OFFSET_M).toEqual({ dem: 0.5, vgg: 1, coast: 1, coastHD: 2, s111: 2, tracking: 3 });
    expect(frame.LEGACY_PLANAR_Y).toEqual({
        volumeTop: 0.25,
        coast: 0.251,
        dem: 0.251,
        geotectonicFill: 0.2514,
        geotectonic: 0.2515,
        tracking: 0.252,
        vgg: 0.252,
        s102: 0.253,
        s104: 0.254,
        wms: 0.255,
    });
    expect(frame.GLOBE_R).toEqual({
        dem: 1.005,
        field: 1.005,
        // On the terrain's sea level, as on the plane: its STACK_OFFSET_M metres (Kaveh 2026-11-26, "Coastlines
        // only", "Floating layers first"); features and stations placed on their ground from there
        coast: 1.005 + 2 * frame.GLOBE_Y_PER_METER,
        wms: 1.006,
        wfs: 1.005,
        sos: 1.005,
        geotectonic: 1.005,
        tracking: 1.005 + 3 * frame.GLOBE_Y_PER_METER,
        s111: 1.005 + 2 * frame.GLOBE_Y_PER_METER,
    });
    expect(frame.WORLD_SIZE).toEqual({ x: 720, y: 360, z: 29 });
    // The grid's edges: its 0.5° cells' centres are UU-P07's ±179.75° / ±89.75° (Kaveh 2026-11-14, "Strike the frame")
    expect(frame.DATA_EXTENTS).toEqual({ lonMin: -180, lonMax: 180, latMin: -90, latMax: 90 });
    expect(frame.xToLon(0)).toBe(-179.75);
    expect(frame.xToLon(719)).toBe(179.75);
    expect(frame.yToLat(0)).toBe(89.75);
    expect(frame.MIN_VIEWPORT_CELLS * frame.LON_DEG_PER_PIXEL).toBe(4);
});

test('one depth convention: km, positive down, UU-P07 reference span', () => {
    expect(frame.DEPTH_MIN).toBe(5);
    expect(frame.DEPTH_MAX).toBe(2815.5);
    expect(frame.DEPTH_BOUNDS_KM).toEqual({ top: 5, bottom: 2815 });
    expect(frame.DEPTH_VALUES_KM).toEqual([
        5, 15, 27.5, 52.5, 90, 135, 185, 235, 285, 335, 385, 440, 500, 562.5, 627.5, 710, 810, 920, 1040, 1175, 1325,
        1500, 1700, 1900, 2100, 2300, 2480, 2650, 2815.5,
    ]);
    expect(frame.EARTH_RADIUS_KM).toBe(6371);
    expect(frame.INNER_RADIUS).toBe((6371 - 2815.5) / 6371);
    expect(frame.depthToNormalized(frame.DEPTH_MIN)).toBe(0);
    expect(frame.normalizedToDepth(1)).toBe(frame.DEPTH_MAX);
    const surface = frame.sphericalToCartesian(30, 45, 0);
    expect(Math.hypot(surface.x, surface.y, surface.z)).toBeCloseTo(1, 12);
    expect(frame.cartesianToSpherical(0, 0, 1 - 100 / 6371).depth).toBeCloseTo(100, 9);
});

test('lonLatToSphere is the renderers former inline formula', () => {
    const D = Math.PI / 180;
    for (const [lon, lat, r] of [
        [0, 0, 1],
        [12.5, 43.2, 1.005],
        [-170.25, -60.1, 1.02],
        [179.75, 89.75, 1.012],
    ]) {
        const cLat = Math.cos(lat * D);
        const out = new Float32Array(5);
        frame.lonLatToSphere(lon, lat, r, out, 2);
        expect(frame.lonLatToSphere(lon, lat, r)).toEqual([
            r * cLat * Math.sin(lon * D),
            r * Math.sin(lat * D),
            r * cLat * Math.cos(lon * D),
        ]);
        expect([...out.slice(2)]).toEqual([...Float32Array.from(frame.lonLatToSphere(lon, lat, r))]);
    }
    // lon 0 faces +z, lon 90 faces +x, north is +y
    expect(frame.lonLatToSphere(0, 0, 1)).toEqual([0, 0, 1]);
    expect(frame.lonLatToSphere(90, 0, 1)[0]).toBeCloseTo(1, 15);
    expect(frame.lonLatToSphere(0, 90, 1)[1]).toBe(1);
});

test('globe radii and legacy Y slots are not hand-placed outside the module', () => {
    const offenders = [];
    for (const f of [...jsFiles('src/app'), ...jsFiles('src/rendering'), 'prism-app.html']) {
        fs.readFileSync(path.join(ROOT, f), 'utf8')
            .split(/\r?\n/)
            .forEach((line, i) => {
                const radius = /(radius|_r)\s*=\s*1\.0\d+\s*;/i.test(line);
                const legacyY = /(\?\?|\|\||=|:)\s*0\.25(1|2|3|4|5|14|15)\b/.test(line);
                if (radius || legacyY) offenders.push(`${f}:${i + 1}`);
            });
    }
    expect(offenders).toEqual([]);
});

test('spherical layers sit on their globe radii', async ({ prismPage: page }) => {
    test.setTimeout(180000);
    // The bundled S-102: a 2-D field (IHO S-102 group) on the field radius
    await page.waitForFunction(
        () => {
            const ds = projectManager.getAllDatasets().find((d) => d.dataMetadata?.group === 'IHO S-102');
            return APP.layers.get(ds?.id)?.tiles.length > 0;
        },
        null,
        { timeout: 120000 }
    );
    const pageErrors = [];
    page.on('pageerror', (e) => pageErrors.push(e.message));
    const r = await page.evaluate(async () => {
        const ctrl = APP.controlPanel.controls.get('Projection');
        ctrl.element.value = 'Spherical';
        ctrl.element.dispatchEvent(new Event('change', { bubbles: true }));
        await new Promise((res) => setTimeout(res, 400));
        APP.requestRender?.();
        await new Promise((res) => requestAnimationFrame(() => requestAnimationFrame(res)));
        const radius = (geom) => {
            const p = geom.attributes.position.array;
            return Math.hypot(p[0], p[1], p[2]);
        };
        const coast = APP.layers.get(bundledId('coastlines')).renderer;
        const coastLine = coast.groupSpherical?.children.find((c) => c.geometry?.attributes?.position);
        const s102 = projectManager.getAllDatasets().find((d) => d.dataMetadata?.group === 'IHO S-102');
        return {
            projection: APP.currentProjection,
            coast: coastLine ? radius(coastLine.geometry) : null,
            s102: radius(APP.layers.get(s102.id).tiles[0].surface.sphere.geometry),
        };
    });
    expect(r.projection).toBe('spherical');
    // The coastlines on the terrain's sea level (1.005), with the IHO surface flush with it
    expect(r.coast).toBeCloseTo(1.005, 6);
    expect(r.s102).toBeCloseTo(1.005, 6);
    expect(pageErrors).toEqual([]);
});

test('prism-app facades and layers read the frame module', async ({ prismPage: page }) => {
    await page.waitForFunction(() => !!APP.terrainDem?.(), null, { timeout: 60000 });
    const r = await page.evaluate(async () => {
        const f = await import('./src/utils/CoordinateTransforms.js');
        return {
            wypm: APP.WORLD_Y_PER_METER === f.WORLD_Y_PER_METER,
            m2y: APP.metersToWorldY === f.metersToWorldY,
            coast: APP.layers.get(bundledId('coastlines')).renderer.planarYOffset === f.metersToWorldY(1),
            coastHD: APP.layers.get(bundledId('coastlinesHD')).renderer.planarYOffset === f.metersToWorldY(2),
            tracking: APP.layers.get(bundledId('yelkouan')).renderer.yOffset === f.metersToWorldY(3),
            demR: APP.terrainDem().sphereRadius,
            grid: APP.WORLD_SIZE,
            ext: APP.DATA_EXTENTS,
            sceneDepth: APP.SCENE_DEPTH_METERS,
        };
    });
    expect(r).toEqual({
        wypm: true,
        m2y: true,
        coast: true,
        coastHD: true,
        tracking: true,
        demR: 1.005,
        grid: { x: 720, y: 360, z: 29 },
        ext: { lonMin: -180, lonMax: 180, latMin: -90, latMax: 90 },
        sceneDepth: 6_000_000,
    });
});
