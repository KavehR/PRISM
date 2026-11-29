/**
 * PRISM's version, MAJOR.MINOR.BUILD (Kaveh 2026-11-29, "Every commit",
 * "Your word"): MAJOR.MINOR = PRISM_VERSION (src/app/version.js), raised by
 * hand; BUILD = the commits on master since the first. git writes the whole
 * version into src/version.json (tools/version.mjs); a page reads it once at
 * its start, MAJOR.MINOR alone without it (a copy git did not write it in).
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { test, expect } from '@playwright/test';
import { APP_BASE } from '../helpers/app-base.mjs';
import { PRISM_VERSION, VERSION_FORMAT } from '../../src/app/version.js';
import { VERSION_FILE, versionOf } from '../../tools/version.mjs';
import { prismVersion } from '../../tools/make-release.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const git = (...args) => execFileSync('git', args, { cwd: ROOT, encoding: 'utf8' }).trim();
const HARNESS_URL = `${APP_BASE}/tests/unit/__version-harness.html`;
const FILE_URL = `**${APP_BASE}/src/version.json`;

test('the version is MAJOR.MINOR and the count of commits; npm and the releases follow MAJOR.MINOR', () => {
    const count = Number(git('rev-list', '--count', 'HEAD'));
    const v = versionOf();
    expect(v).toEqual({
        format: VERSION_FORMAT,
        version: `${PRISM_VERSION}.${count}`,
        release: PRISM_VERSION,
        build: count,
        commit: git('log', '-1', '--format=%h'),
        date: git('log', '-1', '--format=%ci').slice(0, 10),
    });
    expect(PRISM_VERSION).toMatch(/^\d+\.\d+$/);
    // The release spin-offs pin to (releases/<version>/) and npm's field (MAJOR.MINOR.0)
    expect(prismVersion()).toBe(PRISM_VERSION);
    expect(JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version).toBe(`${PRISM_VERSION}.0`);
    // git does not keep the file; where its hooks wrote it, it names the commit checked out
    expect(git('check-ignore', 'src/version.json')).toBe('src/version.json');
    if (fs.existsSync(VERSION_FILE)) {
        const written = JSON.parse(fs.readFileSync(VERSION_FILE, 'utf8'));
        expect(written, 'src/version.json is behind git: run node tools/version.mjs --install').toEqual(v);
    }
});

test.describe('a page', () => {
    test.beforeEach(async ({ page }) => {
        await page.route(HARNESS_URL, (route) =>
            route.fulfill({ contentType: 'text/html', body: '<!doctype html><meta charset="utf-8">' })
        );
        await page.goto(HARNESS_URL);
    });

    const readIt = (page) =>
        page.evaluate(async () => {
            const { currentVersion, loadVersion, versionLine } = await import('../../src/app/version.js');
            const before = { ...currentVersion() };
            const read = { ...(await loadVersion()) };
            return { before, read, line: versionLine(), again: (await loadVersion()) === currentVersion() };
        });

    test('reads the version git wrote, once', async ({ page }) => {
        const file = {
            format: VERSION_FORMAT,
            version: '1.0.1335',
            release: '1.0',
            build: 1335,
            commit: '3588537a',
            date: '2026-11-28',
        };
        let asked = 0;
        await page.route(FILE_URL, (route) => {
            asked++;
            route.fulfill({ contentType: 'application/json', body: JSON.stringify(file) });
        });
        const r = await readIt(page);
        expect(r.before).toEqual({ version: PRISM_VERSION, release: PRISM_VERSION, build: null, commit: '', date: '' });
        expect(r.read).toEqual(file);
        expect(r.line).toBe('v1.0.1335 · 3588537a · 2026-11-28');
        expect(r.again).toBe(true);
        expect(asked).toBe(1);
    });

    for (const [what, reply] of [
        ['without the file', { status: 404, body: 'Not found' }],
        ['with another file', { contentType: 'application/json', body: '{"format": "other/v1", "version": "9"}' }],
    ]) {
        test(`shows MAJOR.MINOR alone ${what}`, async ({ page }) => {
            await page.route(FILE_URL, (route) => route.fulfill(reply));
            const r = await readIt(page);
            expect(r.read).toEqual(r.before);
            expect(r.line).toBe(`v${PRISM_VERSION}`);
        });
    }
});
