/**
 * Play is PRISM's only typeface, regular or bold (Kaveh 2026-11-09): no page,
 * stylesheet or inline style names another font, and main.css holds both
 * weights. What the browser really draws: smoke/play-font.spec.mjs.
 */
import { test, expect } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

/** The app's own sources (vendored libraries and MetaCube's offline tools aside) */
const sources = () =>
    execFileSync('git', ['ls-files', 'src', 'plugins', 'programs', 'prism-app.html'], { cwd: ROOT, encoding: 'utf8' })
        .split('\n')
        .filter((file) => /\.(css|html|js|mjs)$/.test(file) && !/\/(libs|tools)\//.test(file));

// A value's first part: `font-family: X,` `fontFamily: 'X',` `font: 12px X,` `ctx.font = '12px X'`
const DECLARATION = /\b(font-family|fontFamily|font)\s*[:=]\s*([^;,}\n]+)/g;

test('no source names another font than Play', () => {
    const found = [];
    for (const file of sources()) {
        fs.readFileSync(path.join(ROOT, file), 'utf8')
            .split('\n')
            .forEach((line, i) => {
                // Without a template literal's ${…}, whose braces would end the value
                for (const [text, , value] of line.replace(/\$\{[^}]*\}/g, '').matchAll(DECLARATION)) {
                    if (!/\bPlay\b|\binherit\b/.test(value)) found.push(`${file}:${i + 1}: ${text.trim()}`);
                }
            });
    }
    expect(found).toEqual([]);
});

test('main.css declares Play regular and bold, their files in fonts/', () => {
    const css = fs.readFileSync(path.join(ROOT, 'src/ui/styles/main.css'), 'utf8');
    const faces = [...css.matchAll(/@font-face\s*\{([^}]*)\}/g)].map(([, face]) => ({
        family: face.match(/font-family:\s*'([^']+)'/)?.[1],
        file: face.match(/url\('\.\.\/\.\.\/\.\.\/([^']+)'\)/)?.[1],
        weight: face.match(/font-weight:\s*(\w+)/)?.[1],
    }));
    expect(faces).toEqual([
        { family: 'Play', file: 'fonts/Play-Regular.ttf', weight: 'normal' },
        { family: 'Play', file: 'fonts/Play-Bold.ttf', weight: 'bold' },
    ]);
    for (const { file } of faces) expect(fs.existsSync(path.join(ROOT, file))).toBe(true);
});
