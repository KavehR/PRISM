/**
 * A picture layer's own colour scale and its recolouring (src/rendering/pictureScale.js,
 * src/rendering/pictureRecolourer.js; Kaveh 2026-11-28, the Gradient Editor's "Server Bitmap", his choices
 * "Legend, else brightness", "Its own legend", "Kept as drawn"): the colour bar read from a legend image, vertical
 * (GeoServer: white ground, labels beside it) or horizontal (NASA GIBS: clear ground, an outline, a title), a column
 * of swatches; a legend its data declares; Server Bitmap's stops; the scale's lookup (a colour's place, how near the
 * bar it lies); a picture recoloured on the GPU as the shaders do it.
 */
import { test, expect } from '@playwright/test';
import { APP_BASE } from '../helpers/app-base.mjs';
import { importsFor } from '../../tools/import-map.mjs';

const HARNESS_URL = `${APP_BASE}/tests/unit/__picture-scale-harness.html`;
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

test('a vertical bar on white, its labels beside it: its colours top to bottom, each run at its middle', async ({
    page,
}) => {
    const r = await page.evaluate(async () => {
        const { legendBar } = await import('../../src/rendering/pictureScale.js');
        // 60 × 120, white; a bar 20 wide from row 2 to row 101: five 20-row bands of one colour each; black "labels"
        // at x 30..50 on a few rows
        const w = 60;
        const h = 120;
        const rgba = new Uint8ClampedArray(w * h * 4).fill(255);
        const bands = [
            [182, 0, 208],
            [18, 0, 145],
            [0, 199, 220],
            [229, 235, 2],
            [206, 0, 16],
        ];
        for (let y = 2; y < 102; y++) {
            const c = bands[Math.floor((y - 2) / 20)];
            for (let x = 1; x < 21; x++) rgba.set([...c, 255], (y * w + x) * 4);
        }
        for (const y of [10, 11, 12, 50, 51, 90])
            for (let x = 30; x < 50; x += 2) rgba.set([0, 0, 0, 255], (y * w + x) * 4);
        return legendBar(rgba, w, h);
    });
    expect(r.map((s) => s.rgb)).toEqual([
        [182, 0, 208],
        [18, 0, 145],
        [0, 199, 220],
        [229, 235, 2],
        [206, 0, 16],
    ]);
    expect(r.map((s) => +s.position.toFixed(3))).toEqual([0, 0.25, 0.5, 0.75, 1]);
});

test('a horizontal bar on clear ground, outlined, a title above: its colours left to right, the outline dropped', async ({
    page,
}) => {
    const r = await page.evaluate(async () => {
        const { legendBar } = await import('../../src/rendering/pictureScale.js');
        // 200 × 40, clear; a black outline round a bar from x 20 to 179, rows 15 to 26; inside, red to blue in 160
        // steps; a "title" of black pixels on rows 3..6
        const w = 200;
        const h = 40;
        const rgba = new Uint8ClampedArray(w * h * 4);
        const put = (x, y, c) => rgba.set(c, (y * w + x) * 4);
        for (let y = 14; y <= 27; y++) for (let x = 19; x <= 180; x++) put(x, y, [0, 0, 0, 255]);
        for (let y = 15; y <= 26; y++) {
            for (let x = 20; x <= 179; x++) {
                const t = (x - 20) / 159;
                put(x, y, [Math.round(220 - 170 * t), 60, Math.round(50 + 170 * t), 255]);
            }
        }
        for (let y = 3; y <= 6; y++) for (let x = 80; x < 120; x += 3) put(x, y, [0, 0, 0, 255]);
        const bar = legendBar(rgba, w, h);
        return {
            n: bar.length,
            first: bar[0],
            last: bar.at(-1),
            ordered: bar.every((s, i) => !i || s.position > bar[i - 1].position),
        };
    });
    // Its ends (runs of a few pixels, each its middle's colour), the outline's black dropped at both
    const near = (a, b) => a.every((v, k) => Math.abs(v - b[k]) <= 3);
    expect(near(r.first.rgb, [220, 60, 50])).toBe(true);
    expect(r.first.position).toBe(0);
    expect(near(r.last.rgb, [50, 60, 220])).toBe(true);
    expect(r.last.position).toBe(1);
    expect(r.ordered).toBe(true);
    expect(r.n).toBeGreaterThan(40);
});

test('a column of swatches, gaps and borders between them: one colour each, evenly placed; an icon of one colour: no bar', async ({
    page,
}) => {
    const r = await page.evaluate(async () => {
        const { legendBar } = await import('../../src/rendering/pictureScale.js');
        // 40 × 110 white; four 18 × 18 swatches from y 4, every 26 rows (a grey border round each, 6 white rows
        // between), labels to the right
        const w = 40;
        const h = 110;
        const rgba = new Uint8ClampedArray(w * h * 4).fill(255);
        const put = (x, y, c) => rgba.set([...c, 255], (y * w + x) * 4);
        const colours = [
            [34, 163, 66],
            [247, 209, 23],
            [214, 32, 32],
            [120, 0, 160],
        ];
        colours.forEach((c, i) => {
            const y0 = 4 + i * 26;
            for (let y = y0; y < y0 + 20; y++) {
                for (let x = 2; x < 22; x++) {
                    const border = y === y0 || y === y0 + 19 || x === 2 || x === 21;
                    put(x, y, border ? [128, 128, 128] : c);
                }
            }
            for (let x = 26; x < 36; x += 2) put(x, y0 + 9, [0, 0, 0]);
        });
        const swatches = legendBar(rgba, w, h);
        // An icon: one colour on white
        const icon = new Uint8ClampedArray(20 * 20 * 4).fill(255);
        for (let y = 5; y < 15; y++) for (let x = 5; x < 15; x++) icon.set([10, 120, 200, 255], (y * 20 + x) * 4);
        return { swatches, icon: legendBar(icon, 20, 20) };
    });
    expect(r.swatches.map((s) => s.rgb)).toEqual([
        [34, 163, 66],
        [247, 209, 23],
        [214, 32, 32],
        [120, 0, 160],
    ]);
    expect(r.swatches.map((s) => +s.position.toFixed(3))).toEqual([0, 0.333, 0.667, 1]);
    expect(r.icon).toBeNull();
});

test('a declared legend (the tsunami depth colours): its colours evenly placed; Server Bitmap stops at most 16', async ({
    page,
}) => {
    const r = await page.evaluate(async () => {
        const { declaredBar, barStops, BRIGHTNESS_STOPS, MAX_STOPS } =
            await import('../../src/rendering/pictureScale.js');
        const declared = declaredBar([
            { color: '#22a342', label: '0.3 m' },
            { color: '#f7d117', label: '1 m' },
            { color: '#d62020', label: '2 m' },
        ]);
        // A smooth bar of 300 colours, a bend at its middle: at most 16 stops, its ends kept, drawing it within a few
        // levels
        const bar = Array.from({ length: 300 }, (_, i) => {
            const t = i / 299;
            const u = t < 0.5 ? t * 2 : 2 - t * 2;
            return { rgb: [Math.round(255 * t), Math.round(255 * u), Math.round(255 * (1 - t))], position: t };
        });
        const stops = barStops(bar);
        const { rampColour } = await import('../../src/utils/gradientRamp.js');
        const worst = Math.max(
            ...bar.map((s) => Math.max(...rampColour(stops, s.position).map((v, k) => Math.abs(v - s.rgb[k]))))
        );
        return {
            declared,
            few: barStops(declared),
            n: stops.length,
            ends: [stops[0], stops.at(-1)],
            worst,
            max: MAX_STOPS,
            greys: BRIGHTNESS_STOPS.map((s) => [s.position, s.color]),
            none: declaredBar([{ color: '#ffffff' }, { color: 'red' }]),
        };
    });
    expect(r.declared).toEqual([
        { rgb: [34, 163, 66], position: 0 },
        { rgb: [247, 209, 23], position: 0.5 },
        { rgb: [214, 32, 32], position: 1 },
    ]);
    expect(r.few).toEqual([
        { position: 0, color: '#22a342' },
        { position: 0.5, color: '#f7d117' },
        { position: 1, color: '#d62020' },
    ]);
    expect(r.n).toBeLessThanOrEqual(r.max);
    expect(r.ends).toEqual([
        { position: 0, color: '#0000ff' },
        { position: 1, color: '#ff0000' },
    ]);
    expect(r.worst).toBeLessThanOrEqual(8);
    expect(r.greys).toHaveLength(11);
    expect(r.greys[0]).toEqual([0, '#000000']);
    expect(r.greys[5]).toEqual([0.5, '#808080']);
    expect(r.greys[10]).toEqual([1, '#ffffff']);
    expect(r.none).toBeNull();
});

test('the scale’s lookup: a bar colour at its place, near; a colour far from every one kept as drawn', async ({
    page,
}) => {
    const r = await page.evaluate(async () => {
        const { scaleLut, declaredBar, LUT_SIZE, NEAR, FAR } = await import('../../src/rendering/pictureScale.js');
        const lut = await scaleLut(declaredBar([{ color: '#22a342' }, { color: '#f7d117' }, { color: '#d62020' }]));
        // The cell nearest to a colour (the lookup's grid: LUT_SIZE levels a channel, 0 to 255)
        const at = ([cr, cg, cb]) => {
            const k = (v) => Math.round((v / 255) * (LUT_SIZE - 1));
            const o = ((k(cb) * LUT_SIZE + k(cg)) * LUT_SIZE + k(cr)) * 2;
            return [lut[o], lut[o + 1]];
        };
        return {
            size: lut.length === LUT_SIZE ** 3 * 2,
            green: at([34, 163, 66]),
            yellow: at([247, 209, 23]),
            red: at([214, 32, 32]),
            black: at([0, 0, 0]),
            white: at([255, 255, 255]),
            band: [NEAR, FAR],
        };
    });
    expect(r.size).toBe(true);
    expect(r.green).toEqual([0, 255]);
    expect(r.yellow).toEqual([128, 255]);
    expect(r.red).toEqual([255, 255]);
    // Off the scale: kept as the server drew it
    expect(r.black[1]).toBe(0);
    expect(r.white[1]).toBe(0);
    expect(r.band).toEqual([24, 48]);
});

test('a picture recoloured on the GPU: each colour the ramp’s at its place, off-scale and clear pixels as drawn', async ({
    page,
}) => {
    const r = await page.evaluate(async () => {
        const { scaleLut, declaredBar, rampBytes } = await import('../../src/rendering/pictureScale.js');
        const { recolourOnGpu } = await import('../../src/rendering/pictureRecolourer.js');
        const lut = await scaleLut(declaredBar([{ color: '#22a342' }, { color: '#f7d117' }, { color: '#d62020' }]));
        // The ramp: blue at 0, white at 0.5, magenta at 1
        const ramp = rampBytes([
            { position: 0, color: '#0000ff' },
            { position: 0.5, color: '#ffffff' },
            { position: 1, color: '#ff00ff' },
        ]);
        // Six pixels: the three bands, black (off the scale), clear, a mid grey (by brightness: its place 0.5)
        const picture = document.createElement('canvas');
        picture.width = 6;
        picture.height = 2;
        const ctx = picture.getContext('2d');
        const pixels = new ImageData(6, 2);
        const row = [
            [34, 163, 66, 255],
            [247, 209, 23, 255],
            [214, 32, 32, 255],
            [0, 0, 0, 255],
            [0, 0, 0, 0],
            [128, 128, 128, 255],
        ];
        // Row 0 different from row 1 (its order kept: the top row stays on top)
        row.forEach((c, i) => {
            pixels.data.set(c, i * 4);
            pixels.data.set([10, 10, 10, 255], (6 + i) * 4);
        });
        ctx.putImageData(pixels, 0, 0);
        const read = (canvas) => {
            const c = document.createElement('canvas');
            c.width = canvas.width;
            c.height = canvas.height;
            const x = c.getContext('2d');
            x.drawImage(canvas, 0, 0);
            return Array.from(x.getImageData(0, 0, c.width, c.height).data);
        };
        const legend = read(recolourOnGpu(picture, { mode: 1, lut, ramp }));
        const bright = read(recolourOnGpu(picture, { mode: 2, lut: null, ramp }));
        const px = (data, i) => data.slice(i * 4, i * 4 + 4);
        return {
            legend: [0, 1, 2, 3, 4].map((i) => px(legend, i)),
            lowerRow: px(legend, 6),
            grey: px(bright, 5),
            black: px(bright, 3),
        };
    });
    const near = (a, b) => a.every((v, k) => Math.abs(v - b[k]) <= 3);
    expect(near(r.legend[0], [0, 0, 255, 255])).toBe(true); // green: place 0
    expect(near(r.legend[1], [255, 255, 255, 255])).toBe(true); // yellow: place 0.5
    expect(near(r.legend[2], [255, 0, 255, 255])).toBe(true); // red: place 1
    expect(r.legend[3]).toEqual([0, 0, 0, 255]); // black: off the scale, as drawn
    expect(r.legend[4][3]).toBe(0); // clear stays clear
    expect(near(r.lowerRow, [10, 10, 10, 255])).toBe(true); // the second row stays below (off the scale)
    expect(near(r.grey, [255, 255, 255, 255])).toBe(true); // by brightness: mid grey at 0.5
    expect(near(r.black, [0, 0, 255, 255])).toBe(true); // by brightness: black at 0
});

test('the shaders’ recolouring compiles in a WebGL2 fragment shader, plain and premultiplied', async ({ page }) => {
    const r = await page.evaluate(async () => {
        const { PICTURE_SCALE_GLSL } = await import('../../src/rendering/pictureScale.js');
        const gl = document.createElement('canvas').getContext('webgl2');
        const source = `#version 300 es
precision highp float;
uniform vec2 rc;
uniform vec4 colour;
out vec4 result;
${PICTURE_SCALE_GLSL}
void main() {
    result = pictureRecolourPremultiplied(colour, rc) + vec4(pictureRecolour(colour.rgb, rc), 0.0);
}`;
        const s = gl.createShader(gl.FRAGMENT_SHADER);
        gl.shaderSource(s, source);
        gl.compileShader(s);
        return { ok: gl.getShaderParameter(s, gl.COMPILE_STATUS), log: gl.getShaderInfoLog(s) };
    });
    expect(r.log).toBe('');
    expect(r.ok).toBe(true);
});
