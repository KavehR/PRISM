/**
 * One import map (H18): every page that boots PRISM's modules carries the
 * map of src/app/importMap.json with its own way to the code, as
 * tools/import-map.mjs writes it, and no version numbers (browsers re-check
 * src/ on every visit). When this fails: node tools/import-map.mjs.
 */
import { test, expect } from '@playwright/test';
import { PAGES, importsFor, pageImports } from '../../tools/import-map.mjs';

for (const { file, prefix } of PAGES) {
    test(`${file} carries the one import map`, () => {
        expect(pageImports(file)).toEqual(importsFor(prefix));
    });
}
