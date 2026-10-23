/**
 * Publishing spin-offs (E7): a release of PRISM's code
 * (tools/make-release.mjs) holds src and every vendor file pages load, and
 * is made once; the publish endpoint (api/publish-spinoff.php) never
 * replaces a page unless asked to (SF1).
 */
import { test, expect } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { APP_BASE } from '../helpers/app-base.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const SCRIPT = path.join(ROOT, 'tools/make-release.mjs');

test('a release holds src and the files pages load, and is made only once', () => {
    const out = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'prism-release-')), 'release');
    try {
        execFileSync(process.execPath, [SCRIPT, '--out', out], { stdio: 'pipe' });
        const template = fs.readFileSync(path.join(ROOT, 'src/ui/generators/spinoff.html'), 'utf8');
        // Every code link of the page template, the DEM worker, the font, the libraries code loads
        const links = [...template.matchAll(/\{\{CODE\}\}([^"]+)"/g)].map((m) => m[1]);
        const loaded = [
            'lz4Worker.js',
            'libs/node_modules/lz4-wasm/dist/bundle.js',
            'fonts/Play-Regular.ttf',
            'libs/sql.js/sql-wasm.js',
            'libs/sql.js/sql-wasm.wasm',
            'libs/geotiff/geotiff.min.js',
            'libs/h5wasm/hdf5_hl.js',
            'libs/h5wasm/hdf5_util.js',
            'libs/h5wasm/plugins/libH5Zzstd.so',
            'libs/proj4/proj4.js',
            'libs/uuidv7-main/dist/index.js',
            'libs/three.js-master/examples/jsm/controls/OrbitControls.js',
        ];
        expect(links.length).toBe(16);
        expect([...links, ...loaded].filter((rel) => !fs.existsSync(path.join(out, rel)))).toEqual([]);
        // Made once: a second run stops and changes nothing
        let failed = null;
        try {
            execFileSync(process.execPath, [SCRIPT, '--out', out], { stdio: 'pipe' });
        } catch (e) {
            failed = { status: e.status, said: String(e.stderr) };
        }
        expect(failed?.status).toBe(1);
        expect(failed?.said).toContain('a release never changes. Bump PRISM_VERSION first.');
    } finally {
        fs.rmSync(path.dirname(out), { recursive: true, force: true });
    }
});

test('the publish endpoint never replaces a page unless asked to', async ({ request }) => {
    const rel = 'programs/__e7-publish-probe.html';
    const file = path.join(ROOT, rel);
    const post = (html, replace) =>
        request.post(`${APP_BASE}/api/publish-spinoff.php`, { data: { path: rel, html, ...(replace && { replace }) } });
    try {
        const first = await post('<p>one</p>');
        const again = await post('<p>two</p>');
        const kept = fs.readFileSync(file, 'utf8');
        const replaced = await post('<p>three</p>', true);
        expect(first.status()).toBe(200);
        expect(again.status()).toBe(409);
        expect(await again.json()).toMatchObject({ ok: false, exists: true, path: rel });
        expect(kept).toBe('<p>one</p>');
        expect(replaced.status()).toBe(200);
        expect(fs.readFileSync(file, 'utf8')).toBe('<p>three</p>');
    } finally {
        fs.rmSync(file, { force: true });
    }
});
