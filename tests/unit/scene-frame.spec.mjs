/**
 * H12/H04 regression: the scene frame (world Y per metre, stacking offsets,
 * legacy planar Y slots, globe radii, viewport grid) lives in one module
 * with the values the renderers hand-placed before, and prism-app's APP
 * facades and live layers read it.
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
        iho: 1.005,
        wms: 1.006,
        wfs: 1.007,
        wcs: 1.008,
        sos: 1.009,
        coast: 1.01,
        geotectonic: 1.012,
        tracking: 1.015,
        s111: 1.02,
    });
    expect(frame.WORLD_SIZE).toEqual({ x: 720, y: 360, z: 29 });
    expect(frame.DATA_EXTENTS).toEqual({ lonMin: -179.75, lonMax: 179.75, latMin: -89.75, latMax: 89.75 });
    expect(frame.MIN_VIEWPORT_CELLS * frame.LON_DEG_PER_PIXEL).toBe(4);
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

test('prism-app facades and layers read the frame module', async ({ prismPage: page }) => {
    const r = await page.evaluate(async () => {
        const f = await import('./src/utils/CoordinateTransforms.js');
        return {
            wypm: APP.WORLD_Y_PER_METER === f.WORLD_Y_PER_METER,
            m2y: APP.metersToWorldY === f.metersToWorldY,
            coast: APP.coastlineRenderer.planarYOffset === f.metersToWorldY(1),
            coastHD: APP.coastlineTileRenderer.planarYOffset === f.metersToWorldY(2),
            tracking: APP.trackingRenderer.yOffset === f.metersToWorldY(3),
            demR: APP.demRendererGEBCO.sphereRadius,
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
        ext: { lonMin: -179.75, lonMax: 179.75, latMin: -89.75, latMax: 89.75 },
        sceneDepth: 6_000_000,
    });
});
