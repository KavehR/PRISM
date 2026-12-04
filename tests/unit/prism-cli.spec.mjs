/**
 * PRISM's command (bin/prism.mjs, the npm package's, run by npx): its server answers a copy's files as the
 * install's .htaccess rules do, never a file outside the copy, a hidden file or the package's own; its copy fills a
 * new folder with PRISM, without the package's files.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test, expect } from '@playwright/test';
import { ROOT, copy, fileFor, serve, version } from '../../bin/prism.mjs';

let server;
let base;

test.beforeAll(async () => {
    server = serve({ port: 0, portGiven: true, host: '127.0.0.1' });
    await new Promise((resolve) => server.once('listening', resolve));
    base = `http://127.0.0.1:${server.address().port}`;
});

test.afterAll(() => new Promise((resolve) => server.close(resolve)));

test('the page and its modules, with their types and the no-cache rule', async () => {
    const page = await fetch(`${base}/`);
    expect(page.status).toBe(200);
    expect(page.headers.get('content-type')).toBe('text/html; charset=utf-8');
    expect(page.headers.get('cache-control')).toBe('no-cache');
    expect(await page.text()).toContain('<title>');

    const module = await fetch(`${base}/src/app/version.js`);
    expect(module.status).toBe(200);
    expect(module.headers.get('content-type')).toBe('text/javascript; charset=utf-8');

    // A folder without its slash is sent to it; with it, its page
    const folder = await fetch(`${base}/programs/hello-world`, { redirect: 'manual' });
    expect(folder.status).toBe(301);
    expect(folder.headers.get('location')).toBe('/programs/hello-world/');
    expect((await fetch(`${base}/programs/hello-world/`)).status).toBe(200);
});

test('nothing outside the copy, no hidden file, no package file, no PHP', async () => {
    for (const p of [
        '/../package.json',
        '/%2e%2e/%2e%2e/Windows/win.ini',
        '/src/..%2f..%2fpackage.json',
        '/src%5c..%5c..%5cpackage.json',
        '/.htaccess',
        '/.git/config',
        '/bin/prism.mjs',
        '/package.json',
        '/no/such/file.js',
    ]) {
        expect((await fetch(`${base}${p}`)).status, p).toBe(404);
    }
    expect(fileFor('/%00')).toBeNull();
    expect((await fetch(`${base}/api/cors-proxy.php`)).status).toBe(501);
    expect((await fetch(`${base}/`, { method: 'POST' })).status).toBe(405);
});

test('revalidation, byte ranges and the data folder’s cross-origin header', async () => {
    const first = await fetch(`${base}/data/home.json`);
    const etag = first.headers.get('etag');
    expect(first.headers.get('access-control-allow-origin')).toBe('*');
    expect((await fetch(`${base}/data/home.json`, { headers: { 'If-None-Match': etag } })).status).toBe(304);

    const size = fs.statSync(path.join(ROOT, 'data/home.json')).size;
    const part = await fetch(`${base}/data/home.json`, { headers: { Range: 'bytes=0-9' } });
    expect(part.status).toBe(206);
    expect(part.headers.get('content-range')).toBe(`bytes 0-9/${size}`);
    expect((await part.text()).length).toBe(10);
    expect((await fetch(`${base}/data/home.json`, { headers: { Range: `bytes=${size}-` } })).status).toBe(416);
    expect((await fetch(`${base}/src/app/version.js`)).headers.get('access-control-allow-origin')).toBeNull();
});

test('copy fills a new folder with PRISM, without the package’s files, and refuses a full one', () => {
    // A small PRISM as a package holds it (the working folder's heavy data must never be copied by a test)
    const work = fs.mkdtempSync(path.join(os.tmpdir(), 'prism-copy-'));
    const from = path.join(work, 'package');
    try {
        for (const [file, text] of [
            ['prism-app.html', '<title>PRISM</title>'],
            ['src/app/Prism.js', 'export {};'],
            ['data/.htaccess', 'Header set X 1'],
            ['bin/prism.mjs', '#!/usr/bin/env node'],
            ['package.json', '{}'],
            ['.npmignore', '#'],
        ]) {
            fs.mkdirSync(path.dirname(path.join(from, file)), { recursive: true });
            fs.writeFileSync(path.join(from, file), text);
        }
        const site = copy(path.join(work, 'site'), from);
        expect(fs.readdirSync(site).sort()).toEqual(['data', 'prism-app.html', 'src']);
        expect(fs.existsSync(path.join(site, 'src/app/Prism.js'))).toBe(true);
        expect(fs.existsSync(path.join(site, 'data/.htaccess'))).toBe(true);
        expect(() => copy(site, from)).toThrow(/not empty/);
        expect(() => copy(path.join(from, 'inside'), from)).toThrow(/outside PRISM/);
    } finally {
        fs.rmSync(work, { recursive: true, force: true });
    }
    expect(version()).toMatch(/^\d+\.\d+/);
});
