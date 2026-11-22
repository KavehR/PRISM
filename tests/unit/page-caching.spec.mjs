/**
 * Browsers re-check what changes with an update on every visit (Kaveh 2026-11-22, "Page caching"): every page (the
 * root's .htaccess), the code, styles and shaders under src/, plugins/ and programs/ (their own), PRISM's data
 * descriptions (data/.htaccess). A page kept from before an update ran beside the new code until a hard refresh.
 * Checked on the files (no server needed): each such tracked file lies under a folder whose .htaccess, or one above
 * it, sends "Cache-Control: no-cache" for its name (Apache's FilesMatch reads the file's own name).
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { test, expect } from '@playwright/test';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const TRACKED = execFileSync('git', ['ls-files', '-z'], { cwd: ROOT, encoding: 'utf8' }).split('\0').filter(Boolean);

/** The FilesMatch patterns of a folder's .htaccess that send no-cache (none: []) */
const rules = new Map();
function noCacheRules(dir) {
    if (!rules.has(dir)) {
        const file = path.join(ROOT, dir, '.htaccess');
        const found = [];
        if (fs.existsSync(file)) {
            const text = fs.readFileSync(file, 'utf8');
            for (const m of text.matchAll(/<FilesMatch\s+"([^"]+)">([\s\S]*?)<\/FilesMatch>/g)) {
                if (/Header\s+set\s+Cache-Control\s+"no-cache"/.test(m[2])) found.push(new RegExp(m[1]));
            }
        }
        rules.set(dir, found);
    }
    return rules.get(dir);
}

/** Whether a no-cache rule of its folder or one above reaches the file */
function rechecked(rel) {
    const name = path.posix.basename(rel);
    for (let dir = path.posix.dirname(rel); ; dir = path.posix.dirname(dir)) {
        const here = dir === '.' ? '' : dir;
        if (noCacheRules(here).some((re) => re.test(name))) return true;
        if (dir === '.' || dir === '/') return false;
    }
}

/** What an update changes in place and the pages load: pages, code, styles, shaders, data descriptions */
const SHOULD = TRACKED.filter((rel) => {
    if (/^(libs|tests|node_modules|tools)\//.test(rel)) return false;
    if (/\.html$/.test(rel)) return true;
    if (/^(src|plugins|programs)\//.test(rel) && /\.(js|mjs|css|glsl)$/.test(rel)) return true;
    return /^data\//.test(rel) && /\.(json|prism)$/.test(rel);
});

test('every page, and the code, styles, shaders and data descriptions the pages load, are re-checked on every visit', () => {
    // The pages the reports named: the app, MetaCube's, the flight's and its styles, the spin-off template
    for (const rel of [
        'prism-app.html',
        'plugins/metacube/index.html',
        'programs/bathymetric-flight/index.html',
        'programs/bathymetric-flight/flight.css',
        'src/ui/generators/spinoff.html',
        'src/app/Prism.js',
        'data/plugins.json',
    ]) {
        expect(SHOULD).toContain(rel);
    }
    expect(SHOULD.length).toBeGreaterThan(300);
    expect(SHOULD.filter((rel) => !rechecked(rel))).toEqual([]);
});
