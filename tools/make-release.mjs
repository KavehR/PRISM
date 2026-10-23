#!/usr/bin/env node
/**
 * make-release.mjs — A release of PRISM's code: releases/<version>/, the
 * code published spin-off pages are pinned to (SpinoffGenerator). The
 * version is PRISM_VERSION (src/project/ProjectManager.js). A release is
 * made once and never changes: when its folder exists the script stops —
 * bump the version first. It copies the working tree as it is: src/ and the
 * vendor files pages load (RELEASE_FILES). Data (data/) and endpoints
 * (api/*.php) stay shared at the app root.
 *
 * Usage: node tools/make-release.mjs [--out <folder>]
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** What a release holds, under the app root: files or whole folders. */
export const RELEASE_FILES = Object.freeze([
    'src',
    'lz4Worker.js',
    'fonts',
    'libs/three.js-master/build',
    'libs/three.js-master/examples/jsm',
    'libs/grapick-master/dist',
    'libs/jquery/jquery-3.6.0.min.js',
    'libs/jquery/jquery-ui-1.12.1.custom',
    'libs/fancytree-master/dist',
    'libs/sql.js',
    'libs/geotiff',
    'libs/h5wasm',
    'libs/proj4',
    'libs/uuidv7-main/dist',
    'libs/node_modules/lz4-wasm/dist',
    'node_modules/xlsx',
    'node_modules/fflate',
]);

/** @returns {string} PRISM_VERSION as ProjectManager.js declares it */
export function prismVersion() {
    const src = fs.readFileSync(path.join(ROOT, 'src/project/ProjectManager.js'), 'utf8');
    const m = src.match(/export const PRISM_VERSION = '([^']+)'/);
    if (!m) throw new Error('PRISM_VERSION not found in src/project/ProjectManager.js');
    return m[1];
}

function main() {
    const i = process.argv.indexOf('--out');
    const version = prismVersion();
    const out = i > 0 ? path.resolve(process.argv[i + 1]) : path.join(ROOT, 'releases', version);
    if (fs.existsSync(out)) {
        console.error(`${out} exists: a release never changes. Bump PRISM_VERSION first.`);
        process.exit(1);
    }
    for (const rel of RELEASE_FILES) {
        const from = path.join(ROOT, rel);
        if (!fs.existsSync(from)) {
            fs.rmSync(out, { recursive: true, force: true });
            console.error(`Missing ${rel}: nothing released.`);
            process.exit(1);
        }
        fs.cpSync(from, path.join(out, rel), { recursive: true });
    }
    console.log(`PRISM ${version} released to ${out}`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
