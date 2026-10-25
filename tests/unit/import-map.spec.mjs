/**
 * One import map (H18): every page that boots PRISM's modules carries the
 * map of src/app/importMap.json with its own way to the code, as
 * tools/import-map.mjs writes it, and no version numbers (browsers re-check
 * src/ on every visit). When this fails: node tools/import-map.mjs.
 * A fresh clone runs without npm install: every library pages load is
 * tracked by git, none comes from node_modules.
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { test, expect } from '@playwright/test';
import { PAGES, importsFor, pageImports } from '../../tools/import-map.mjs';
import { RELEASE_FILES } from '../../tools/make-release.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

for (const { file, prefix } of PAGES) {
    test(`${file} carries the one import map`, () => {
        expect(pageImports(file)).toEqual(importsFor(prefix));
    });
}

test('every library pages load is tracked by git, none from node_modules', () => {
    const worker = fs.readFileSync(path.join(ROOT, 'lz4Worker.js'), 'utf8').match(/from\s+["']\.\/([^"']+)["']/)[1];
    const loaded = [...Object.values(importsFor('')), worker, ...RELEASE_FILES];
    const tracked = (rel) =>
        execFileSync('git', ['ls-files', '--', rel], { cwd: ROOT, encoding: 'utf8' }).trim() !== '';
    expect(loaded.filter((rel) => rel.includes('node_modules'))).toEqual([]);
    expect(loaded.filter((rel) => !tracked(rel))).toEqual([]);
});
