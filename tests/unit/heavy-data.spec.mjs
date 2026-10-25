/**
 * The heavy data stays out of git, so a fork stays light: the paths the data
 * home names (data/home.json) are ignored and hold no tracked file; every
 * data path the bundles, examples and pages name is tracked or one of them
 * (a fork reads it from the data home); no tracked file is over 5 MB.
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { test, expect } from '@playwright/test';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const git = (...args) => execFileSync('git', args, { cwd: ROOT, encoding: 'utf8' });
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const HOME = JSON.parse(read('data/home.json'));
const TRACKED = git('ls-files', '-z').split('\0').filter(Boolean);
const MAX_BYTES = 5 * 1024 * 1024;

const isHeavy = (rel) => HOME.paths.some((p) => rel.startsWith(p));
const isTracked = (rel) =>
    TRACKED.includes(rel) || TRACKED.some((f) => f.startsWith(rel.endsWith('/') ? rel : rel + '/'));

/** Every string a JSON value holds that starts with data/. */
function dataPaths(value, out = []) {
    if (typeof value === 'string' && value.startsWith('data/')) out.push(value);
    else if (value && typeof value === 'object') for (const v of Object.values(value)) dataPaths(v, out);
    return out;
}

/** The JSON files and page manifests that name data: {name, json}. */
function namers() {
    const files = TRACKED.filter((f) => /^data\/(bundles\/.*\.json|autoload\.json|examples\/.*\.prism)$/.test(f));
    const json = files
        .map((f) => ({ name: f, text: read(f) }))
        .filter(({ text }) => !text.startsWith('PK')) // a Save As ZIP
        .map(({ name, text }) => ({ name, json: JSON.parse(text) }));
    const pages = TRACKED.filter((f) => /^programs\/.*\.html$/.test(f)).flatMap((f) => {
        const m = read(f).match(/<script type="application\/json" id="manifest"[^>]*>([\s\S]*?)<\/script>/);
        return m ? [{ name: f, json: JSON.parse(m[1]) }] : [];
    });
    return [...json, ...pages];
}

test('the data home names heavy paths that git ignores and does not track', () => {
    expect(HOME.format).toBe('prism-data-home/v1');
    expect(isHeavy(HOME.check)).toBe(true);
    for (const p of HOME.paths) {
        // check-ignore exits 1 for a path no rule ignores
        expect(() => git('check-ignore', '-q', '--no-index', p), p).not.toThrow();
        expect(
            TRACKED.filter((f) => f.startsWith(p)),
            p
        ).toEqual([]);
    }
});

test('every data path the bundles, examples and pages name is tracked or heavy', () => {
    const missing = [];
    for (const { name, json } of namers()) {
        for (const rel of dataPaths(json)) if (!isTracked(rel) && !isHeavy(rel)) missing.push(`${name}: ${rel}`);
    }
    // A DEM's tiles sit beside its metadata (its pyramid block)
    for (const rel of new Set(namers().flatMap(({ json }) => dataPaths(json)))) {
        if (!rel.endsWith('_metadata.json') || !isTracked(rel)) continue;
        const folder = JSON.parse(read(rel)).pyramid?.tileFolder;
        const tiles = folder && rel.slice(0, rel.lastIndexOf('/') + 1) + folder + '/';
        if (tiles && !isHeavy(tiles)) missing.push(`${rel}: ${tiles}`);
    }
    expect(missing).toEqual([]);
});

test('no tracked file is over 5 MB', () => {
    const big = TRACKED.filter((f) => {
        try {
            return fs.statSync(path.join(ROOT, f)).size > MAX_BYTES;
        } catch {
            return false; // deleted here, not yet committed
        }
    });
    expect(big).toEqual([]);
});
