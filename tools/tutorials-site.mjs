#!/usr/bin/env node
/**
 * tutorials-site.mjs - The website's Tutorials page data, from data/tutorials/: each tutorial played at x1 in a
 * headless Chromium (prism-app.html?tutorial=<name>), timed from its title card to its end, a picture taken while
 * its last slider glides (the pointer, the halo and the caption in sight; else its last step), cropped to 3:2 and
 * written as WebP by the browser itself; then <site>/src/data/tutorials.json (title, introduction, end, the example
 * it starts from, its captions, its length) and <site>/public/images/tutorials/<name>.webp.
 *
 *   node tools/tutorials-site.mjs [--site ../prism_web_next] [--base http://localhost/prism/] [name ...]
 *
 * Needs the app served (XAMPP's Apache) and Playwright's Chromium.
 *
 * @license MIT
 */
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const option = (name, fallback) => (args.includes(name) ? args[args.indexOf(name) + 1] : fallback);
const site = path.resolve(ROOT, option('--site', '../prism_web_next'));
const base = option('--base', 'http://localhost/prism/');
const only = args.filter((a, i) => !a.startsWith('--') && !['--site', '--base'].includes(args[i - 1]));

/** The picture's size on the page's cards (as the Examples page's) */
const WIDTH = 900;
const HEIGHT = 600;

const index = JSON.parse(await readFile(path.join(ROOT, 'data/tutorials/index.json'), 'utf8'));
const examples = examplesOf(JSON.parse(await readFile(path.join(ROOT, 'data/examples/index.json'), 'utf8')));
const names = index.items.filter((e) => e.name && (!only.length || only.includes(e.name)));

const gpu = process.platform === 'win32' ? ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist'] : [];
const browser = await chromium.launch({ headless: true, args: gpu });
const out = [];
try {
    await mkdir(path.join(site, 'public/images/tutorials'), { recursive: true });
    for (const entry of names) out.push(await take(entry));
} finally {
    await browser.close();
}
const file = path.join(site, 'src/data/tutorials.json');
// The others kept when only some were taken again
let kept = [];
try {
    kept = only.length ? JSON.parse(await readFile(file, 'utf8')).filter((t) => !only.includes(t.name)) : [];
} catch {
    kept = [];
}
const order = index.items.map((e) => e.name);
const all = [...kept, ...out].sort((a, b) => order.indexOf(a.name) - order.indexOf(b.name));
await writeFile(file, `${JSON.stringify(all, null, 2)}\n`);
console.log(`${path.relative(ROOT, file)}: ${all.length} tutorials`);

/** One tutorial played, timed and pictured */
async function take(entry) {
    const tutorial = JSON.parse(await readFile(path.join(ROOT, `data/tutorials/${entry.name}.json`), 'utf8'));
    // The step pictured: the last slider (a value gliding), else the last step
    const slid = tutorial.steps.map((s, i) => (Number.isFinite(s.before) && Number.isFinite(s.after) ? i : -1));
    const pictured = Math.max(...slid) >= 0 ? Math.max(...slid) : tutorial.steps.length - 1;
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    page.on('pageerror', (err) => console.error(`${entry.name}: page error:`, err.message));
    await page.goto(`${base}prism-app.html?tutorial=${entry.name}`);
    await page.waitForFunction(() => window.APP?.tutorial?.state.phase === 'playing', null, { timeout: 240000 });
    const began = Date.now();
    // The pointer on its place: a slider half way (the player's state says when it glides), else its last place
    const slider = Number.isFinite(tutorial.steps[pictured].before);
    await page.waitForFunction(
        ({ k, slider }) =>
            window.APP.tutorial?.state.pos === k &&
            (slider ? window.APP.tutorial.state.gliding : !!document.querySelector('.prism-tutorial-halo.shown')),
        { k: pictured, slider },
        { timeout: 180000, polling: 20 }
    );
    await page.waitForTimeout(slider ? 450 : 1500);
    const shot = await page.screenshot({ type: 'png' });
    await page.waitForFunction(() => window.APP.tutorial?.state.phase === 'ended', null, { timeout: 180000 });
    const seconds = Math.round((Date.now() - began) / 1000);
    const webp = await toWebp(page, shot);
    await writeFile(path.join(site, `public/images/tutorials/${entry.name}.webp`), webp);
    await page.close();
    const example = tutorial.start?.example;
    console.log(`${entry.name}: ${tutorial.steps.length} steps, ${seconds} s, picture of step ${pictured + 1}`);
    return {
        name: entry.name,
        label: entry.label,
        title: tutorial.title,
        intro: tutorial.intro,
        end: tutorial.end,
        example: example ? { key: example, label: examples[example] ?? example } : null,
        steps: tutorial.steps.map((s) => s.caption),
        seconds,
        image: `/images/tutorials/${entry.name}.webp`,
    };
}

/** A screenshot cropped to 3:2 about its middle and scaled to the cards' size, as WebP, drawn by the page's canvas */
async function toWebp(page, png) {
    const data = await page.evaluate(
        async ({ b64, width, height }) => {
            const img = new Image();
            img.src = `data:image/png;base64,${b64}`;
            await img.decode();
            const crop = Math.min(img.width, Math.round((img.height * width) / height));
            const canvas = document.createElement('canvas');
            canvas.width = width;
            canvas.height = height;
            const g = canvas.getContext('2d');
            g.imageSmoothingQuality = 'high';
            g.drawImage(img, (img.width - crop) / 2, 0, crop, img.height, 0, 0, width, height);
            const blob = await new Promise((done) => canvas.toBlob(done, 'image/webp', 0.86));
            const bytes = new Uint8Array(await blob.arrayBuffer());
            let s = '';
            for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
            return btoa(s);
        },
        { b64: png.toString('base64'), width: WIDTH, height: HEIGHT }
    );
    return Buffer.from(data, 'base64');
}

/** The Examples menu's labels by key (data/examples/index.json) */
function examplesOf(examplesIndex) {
    const labels = {};
    const walk = (items = []) => {
        for (const e of items) {
            if (e.file) labels[e.file.replace(/\.prism$/, '')] = e.label;
            if (e.items) walk(e.items);
        }
    };
    walk(examplesIndex.items);
    return labels;
}
