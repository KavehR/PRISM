/**
 * Play is PRISM's only typeface, regular or bold (Kaveh 2026-11-09): no page,
 * stylesheet or inline style names another font, and main.css holds both
 * weights. PRISM Symbols completes it (tools/prism_symbols.py): every character
 * the sources show is in one of the two. What the browser really draws:
 * smoke/play-font.spec.mjs.
 */
import { test, expect } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const espree = createRequire(createRequire(import.meta.url).resolve('eslint'))('espree');

/** The app's own sources (vendored libraries and MetaCube's offline tools aside) */
const sources = () =>
    execFileSync('git', ['ls-files', 'src', 'plugins', 'programs', 'prism-app.html'], { cwd: ROOT, encoding: 'utf8' })
        .split('\n')
        .filter((file) => /\.(css|html|js|mjs)$/.test(file) && !/\/(libs|tools)\//.test(file));

// A value's first part: `font-family: X,` `fontFamily: 'X',` `font: 12px X,` `ctx.font = '12px X'`
const DECLARATION = /\b(font-family|fontFamily|font)\s*[:=]\s*([^;,}\n]+)/g;
// The one exception: the open eye of the Outliner and of the spin-off window, the system's colour emoji (the CSS
// generic family `emoji` and U+FE0F: Chrome keeps PRISM Symbols for it without the family, the system's
// one-colour Segoe UI Symbol without the selector). The hidden eye stays PRISM Symbols'
const OPEN_EYE = { files: new Set(['src/ui/panels/OutlinerPanel.js', 'src/ui/panels/SpinoffPanel.js']), value: /^'?emoji'?$/ };

test('no source names another font than Play', () => {
    const found = [];
    for (const file of sources()) {
        fs.readFileSync(path.join(ROOT, file), 'utf8')
            .split('\n')
            .forEach((line, i) => {
                // Without a template literal's ${…}, whose braces would end the value
                for (const [text, , value] of line.replace(/\$\{[^}]*\}/g, '').matchAll(DECLARATION)) {
                    if (OPEN_EYE.files.has(file) && OPEN_EYE.value.test(value.trim())) continue;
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
        { family: 'Play', file: 'fonts/PRISM-Symbols-Regular.ttf', weight: 'normal' },
        { family: 'Play', file: 'fonts/PRISM-Symbols-Bold.ttf', weight: 'bold' },
    ]);
    for (const { file } of faces) expect(fs.existsSync(path.join(ROOT, file))).toBe(true);
});

/** The characters a font file maps (its cmap's format 4 and 12 subtables) */
function charsOf(file) {
    const b = fs.readFileSync(path.join(ROOT, file));
    const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
    let cmap = 0;
    for (let i = 0; i < dv.getUint16(4); i++) {
        const o = 12 + 16 * i;
        if (b.toString('latin1', o, o + 4) === 'cmap') cmap = dv.getUint32(o + 8);
    }
    const chars = new Set();
    for (let i = 0; i < dv.getUint16(cmap + 2); i++) {
        const s = cmap + dv.getUint32(cmap + 8 + 8 * i);
        if (dv.getUint16(s) === 12) {
            for (let g = 0; g < dv.getUint32(s + 12); g++) {
                const o = s + 16 + 12 * g;
                for (let c = dv.getUint32(o); c <= dv.getUint32(o + 4); c++) chars.add(c);
            }
        } else if (dv.getUint16(s) === 4) {
            const x2 = dv.getUint16(s + 6);
            const end = s + 14;
            const start = end + x2 + 2;
            const delta = start + x2;
            const range = delta + x2;
            for (let k = 0; k < x2 / 2; k++) {
                const last = dv.getUint16(end + 2 * k);
                const first = dv.getUint16(start + 2 * k);
                const offset = dv.getUint16(range + 2 * k);
                for (let c = first; c <= last && c !== 0xffff; c++) {
                    const mapped = offset ? dv.getUint16(range + 2 * k + offset + 2 * (c - first)) : 1;
                    if (mapped) chars.add(c);
                }
            }
        }
    }
    return chars;
}

test('PRISM Symbols: both weights hold the same characters, the stylesheets list exactly those', () => {
    const regular = [...charsOf('fonts/PRISM-Symbols-Regular.ttf')].sort((a, b) => a - b);
    expect([...charsOf('fonts/PRISM-Symbols-Bold.ttf')].sort((a, b) => a - b)).toEqual(regular);
    const listed = regular.filter((c) => c !== 0x20);
    for (const css of ['src/ui/styles/main.css', 'programs/bathymetric-flight/flight.css']) {
        const ranges = [...fs.readFileSync(path.join(ROOT, css), 'utf8').matchAll(/unicode-range:\s*([^;]+);/g)];
        expect(ranges.length, css).toBe(2);
        for (const [, range] of ranges) {
            const chars = range.split(',').flatMap((part) => {
                const [a, b = a] = part.trim().slice(2).split('-').map((h) => parseInt(h, 16));
                return Array.from({ length: b - a + 1 }, (_, i) => a + i);
            });
            expect(chars, css).toEqual(listed);
        }
    }
});

/** What a source file can put on screen: its strings, markup and stylesheet text, comments aside */
function shownText(file, text) {
    const entities = (t) =>
        t.replace(/&(#x[0-9a-f]+|#\d+|[lrud]arr|harr);/gi, (m, e) => {
            if (e[0] === '#') return String.fromCodePoint(/^#x/i.test(e) ? parseInt(e.slice(2), 16) : Number(e.slice(1)));
            return { larr: '←', rarr: '→', uarr: '↑', darr: '↓', harr: '↔' }[e.toLowerCase()];
        });
    const cssEscapes = (t) =>
        t.replace(/\\([0-9a-f]{2,6})\s?/gi, (m, h) => (parseInt(h, 16) > 0x7f ? String.fromCodePoint(parseInt(h, 16)) : m));
    const ofCss = (t) => cssEscapes(t.replace(/\/\*[\s\S]*?\*\//g, ''));
    const ofJs = (t) => {
        for (const sourceType of ['module', 'script']) {
            try {
                const strings = [];
                (function walk(node) {
                    if (!node || typeof node !== 'object') return;
                    if (Array.isArray(node)) return node.forEach(walk);
                    if (node.type === 'Literal' && typeof node.value === 'string') strings.push(node.value);
                    if (node.type === 'TemplateElement') strings.push(node.value.cooked ?? node.value.raw);
                    Object.values(node).forEach(walk);
                })(espree.parse(t, { ecmaVersion: 'latest', sourceType }));
                return cssEscapes(entities(strings.join('\n')));
            } catch {
                // the other source type
            }
        }
        return entities(t.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1'));
    };
    if (file.endsWith('.css')) return ofCss(text);
    if (!file.endsWith('.html')) return ofJs(text);
    const parts = [];
    const markup = text
        .replace(/<script\b[^>]*>([\s\S]*?)<\/script>/gi, (m, js) => (parts.push(ofJs(js)), ''))
        .replace(/<style\b[^>]*>([\s\S]*?)<\/style>/gi, (m, css) => (parts.push(ofCss(css)), ''))
        .replace(/<!--[\s\S]*?-->/g, '');
    return [...parts, entities(markup)].join('\n');
}

// U+FE0F (the emoji-style selector) is in neither font on purpose: with it, browsers skip PRISM Symbols for their
// own colour emoji. Allowed after the open eye alone (OPEN_EYE above: U+1F441 U+FE0F in the emoji family).
test('every character the sources show is in Play or PRISM Symbols', () => {
    const fonts = new Set([...charsOf('fonts/Play-Regular.ttf'), ...charsOf('fonts/PRISM-Symbols-Regular.ttf')]);
    const missing = new Set();
    for (const file of sources()) {
        let previous = 0;
        for (const ch of shownText(file, fs.readFileSync(path.join(ROOT, file), 'utf8'))) {
            const c = ch.codePointAt(0);
            const openEye = c === 0xfe0f && previous === 0x1f441 && OPEN_EYE.files.has(file);
            if (c >= 0x20 && c !== 0x7f && !fonts.has(c) && !openEye) {
                missing.add(`U+${c.toString(16).toUpperCase().padStart(4, '0')} ${ch} in ${file}`);
            }
            previous = c;
        }
    }
    expect([...missing]).toEqual([]);
});
