/**
 * H01 guard: code resolves URLs through src/utils/appUrls.js (codeUrl /
 * dataUrl) and pages use relative URLs, so no install path such as
 * '/prism/' is written into code.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { test, expect } from '@playwright/test';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const INSTALL_PATH = /['"`(]\/prism\/|localhost\/prism\//;

function files(dir, exts) {
    return fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true }).flatMap((e) => {
        const rel = `${dir}/${e.name}`;
        if (e.isDirectory()) return files(rel, exts);
        return exts.some((x) => e.name.endsWith(x)) ? [rel] : [];
    });
}

test('no hard-coded install path in code', () => {
    const scanned = [
        ...files('src', ['.js', '.glsl']),
        ...files('api', ['.php']),
        ...files('programs/bathymetric-flight', ['.html', '.css']),
        'programs/HMS/Yelkouan_Shearwater/Yelkouan_Tracking.html',
        'prism-app.html',
        'lz4Worker.js',
    ];
    const offenders = [];
    for (const f of scanned) {
        fs.readFileSync(path.join(ROOT, f), 'utf8')
            .split(/\r?\n/)
            .forEach((line, i) => {
                if (INSTALL_PATH.test(line)) offenders.push(`${f}:${i + 1}`);
            });
    }
    expect(scanned.length).toBeGreaterThan(100);
    expect(offenders).toEqual([]);
});
