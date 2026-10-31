#!/usr/bin/env node
/**
 * import-map.mjs — Writes the one import map (src/app/importMap.json: the
 * libraries modules import by name) into every page that boots PRISM's
 * modules, each with the way from the page to the code (PAGES). Chrome
 * reads import maps only inline, so each page carries a copy; the unit test
 * import-map.spec fails when one differs. PRISM's own modules carry no
 * version numbers: browsers re-check src/ on every visit (src/.htaccess).
 *
 * Usage: node tools/import-map.mjs
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** The pages and the way from each to the code */
export const PAGES = Object.freeze([
    { file: 'prism-app.html', prefix: './' },
    { file: 'plugins/metacube/index.html', prefix: '../../' },
    { file: 'programs/bathymetric-flight/index.html', prefix: '../../' },
    { file: 'programs/hello-world/index.html', prefix: '../../' },
    { file: 'programs/HMS/Yelkouan_Shearwater/Yelkouan_Tracking.html', prefix: '../../../' },
    { file: 'src/ui/generators/spinoff.html', prefix: '{{CODE}}' },
]);

const MAP_ELEMENT = /( *)<script type="importmap">[\s\S]*?<\/script>/;

/** @returns {Object<string, string>} The map for a page with that prefix */
export function importsFor(prefix) {
    const source = JSON.parse(fs.readFileSync(path.join(ROOT, 'src/app/importMap.json'), 'utf8'));
    return Object.fromEntries(Object.entries(source).map(([name, rel]) => [name, prefix + rel]));
}

/** @returns {Object<string, string>|null} The imports of a page's inline map, as written */
export function pageImports(file) {
    const m = fs.readFileSync(path.join(ROOT, file), 'utf8').match(MAP_ELEMENT);
    return m ? JSON.parse(m[0].replace(/^[^>]*>|<\/script>$/g, '')).imports : null;
}

function writeMap({ file, prefix }) {
    const full = path.join(ROOT, file);
    const html = fs.readFileSync(full, 'utf8');
    const eol = html.includes('\r\n') ? '\r\n' : '\n';
    const m = html.match(MAP_ELEMENT);
    if (!m) throw new Error(`${file}: no import map`);
    const pad = m[1];
    const json = JSON.stringify({ imports: importsFor(prefix) }, null, 4)
        .split('\n')
        .map((line) => pad + line);
    const element = [`${pad}<script type="importmap">`, ...json, `${pad}</script>`].join(eol);
    fs.writeFileSync(
        full,
        html.replace(MAP_ELEMENT, () => element)
    );
}

function main() {
    for (const page of PAGES) writeMap(page);
    console.log(`Import map written into ${PAGES.length} pages`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
