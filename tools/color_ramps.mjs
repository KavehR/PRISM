/**
 * color_ramps.mjs - The Gradient Editor's ramp library (its "Color Ramp"
 * drop-down, Kaveh 2026-11-28, "QGIS 36 + cmocean") from QGIS's own files:
 * the 35 ramps of its default style library (resources/symbology-style.xml:
 * ColorBrewer's 27, matplotlib's Viridis, Magma, Inferno and Plasma, Cividis,
 * seaborn's Rocket and Mako, Google's Turbo) and cmocean's 22 from its
 * cpt-city catalogue (resources/cpt-city-qgis-min/cmocean/*.svg).
 *
 *   node tools/color_ramps.mjs <symbology-style.xml> <cmocean folder> [out.js]
 *   npx prettier --write src/utils/colorRampLibrary.js
 *
 * The inputs from QGIS's repository (github.com/qgis/QGIS, master, 2026-11-28).
 * Default out: src/utils/colorRampLibrary.js. Each QGIS ramp keeps its stops
 * as QGIS defines them (positions, colours); a cmocean ramp is its 256 steps,
 * one colour each, evenly spaced. Their licences: THIRD-PARTY-NOTICES.md.
 *
 * @license MIT
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DEFAULT_OUT = path.join(ROOT, 'src', 'utils', 'colorRampLibrary.js');

/** Where each of QGIS's ramps comes from (its licence: THIRD-PARTY-NOTICES.md) */
const QGIS_SOURCES = {
    Viridis: 'matplotlib',
    Magma: 'matplotlib',
    Inferno: 'matplotlib',
    Plasma: 'matplotlib',
    Cividis: 'Cividis',
    Rocket: 'seaborn',
    Mako: 'seaborn',
    Turbo: 'Turbo',
};
const CMOCEAN = [
    'algae',
    'amp',
    'balance',
    'curl',
    'deep',
    'delta',
    'dense',
    'diff',
    'gray',
    'haline',
    'ice',
    'matter',
    'oxy',
    'phase',
    'rain',
    'solar',
    'speed',
    'tarn',
    'tempo',
    'thermal',
    'topo',
    'turbid',
];

const hex2 = (v) => Math.round(Number(v)).toString(16).padStart(2, '0');
/** 'r,g,b,a[,…]' → 'rrggbb' (QGIS's colours are opaque) */
function qgisColour(text, where) {
    const [r, g, b, a] = text.split(',').map(Number);
    if (![r, g, b].every((v) => v >= 0 && v <= 255)) throw new Error(`Bad colour ${text} in ${where}`);
    if (a !== undefined && a !== 255) throw new Error(`Translucent colour ${text} in ${where}`);
    return hex2(r) + hex2(g) + hex2(b);
}

/** A ramp's own property (either form QGIS writes: <prop k v> or <Option name value>) */
function prop(block, key) {
    const m =
        block.match(new RegExp(`<prop[^>]*\\bk="${key}"[^>]*\\bv="([^"]*)"`)) ||
        block.match(new RegExp(`<Option[^>]*\\bname="${key}"[^>]*\\bvalue="([^"]*)"`));
    return m ? m[1] : null;
}

/** @returns {{name, source, colors: string[], positions: number[]}[]} QGIS's ramps */
function qgisRamps(xml) {
    const ramps = [];
    for (const [block] of xml.matchAll(/<colorramp\s[^>]*>[\s\S]*?<\/colorramp>/g)) {
        const name = block.match(/\bname="([^"]+)"/)[1];
        const type = block.match(/\btype="([^"]+)"/)[1];
        if (type !== 'gradient') throw new Error(`${name}: ramp type ${type} not read`);
        const colors = [qgisColour(prop(block, 'color1'), name)];
        const positions = [0];
        const stops = prop(block, 'stops');
        for (const stop of stops ? stops.split(':') : []) {
            const [pos, colour] = stop.split(';');
            positions.push(Number(pos));
            colors.push(qgisColour(colour, name));
        }
        positions.push(1);
        colors.push(qgisColour(prop(block, 'color2'), name));
        ramps.push({ name, source: QGIS_SOURCES[name] ?? 'ColorBrewer', colors, positions });
    }
    return ramps;
}

/**
 * A cmocean ramp: its SVG's steps (two stops at each step's ends, one colour;
 * QGIS's cleaned copies write #rgb where they can, leave out black, SVG's
 * default, and join equal neighbours into one longer step), read as 256 even steps
 */
function cmoceanRamp(name, svg) {
    const stops = [...svg.matchAll(/<stop\b([^>]*)>/g)].map(([, attrs]) => {
        const offset = attrs.match(/\boffset="([^"]+)"/);
        const colour = attrs.match(/\bstop-color="#([0-9a-f]{3}|[0-9a-f]{6})"/i);
        if (!offset || /stop-opacity/.test(attrs) || (/stop-color/.test(attrs) && !colour)) {
            throw new Error(`${name}: a stop not read: <stop${attrs}>`);
        }
        const hex = colour ? colour[1] : '000';
        return {
            offset: Number(offset[1]),
            color: (hex.length === 3 ? [...hex].map((c) => c + c).join('') : hex).toLowerCase(),
        };
    });
    const steps = [];
    for (let i = 0; i + 1 < stops.length; i++) {
        const [a, b] = [stops[i], stops[i + 1]];
        if (b.offset > a.offset) {
            if (a.color !== b.color) throw new Error(`${name}: a step of two colours at ${a.offset}`);
            steps.push({ from: a.offset, to: b.offset, color: a.color });
        }
    }
    if (!(steps.length > 100 && steps[0].from === 0 && Math.abs(steps.at(-1).to - 1) < 1e-9)) {
        throw new Error(`${name}: its steps do not cover 0..1`);
    }
    // Each of the 256 steps' colour, read at its middle
    const colors = [];
    for (let k = 0; k < 256; k++) {
        const t = (k + 0.5) / 256;
        colors.push(steps.find((s) => t >= s.from && t < s.to).color);
    }
    return { name, source: 'cmocean', colors, positions: null };
}

/** Positions written only when they are not evenly spaced */
function evenly(positions) {
    const n = positions.length - 1;
    return positions.every((p, i) => Math.abs(p - i / n) < 1e-6);
}

function moduleText(groups) {
    const lines = [
        '/**',
        ' * colorRampLibrary.js - The colour ramps of the Gradient Editor\'s "Color Ramp"',
        " * drop-down, written by tools/color_ramps.mjs from QGIS's own files (do not",
        " * edit by hand): QGIS's default style library (35 ramps) and cmocean's 22 from",
        " * QGIS's cpt-city catalogue. A ramp: [name, source, colours ('rrggbb' each,",
        ' * one string), positions 0..1 (null when evenly spaced)].',
        ' *',
        " * The ramps' colours stay under their authors' licences (ColorBrewer: Apache-",
        ' * style 1.1; Turbo: Apache 2.0; Cividis: Battelle BSD-style; Rocket, Mako:',
        ' * seaborn BSD-3-Clause; Viridis, Magma, Inferno, Plasma: CC0; cmocean: MIT):',
        ' * THIRD-PARTY-NOTICES.md.',
        ' *',
        ' * @license MIT',
        ' */',
        '',
    ];
    for (const [constName, comment, ramps] of groups) {
        lines.push(`/** ${comment} */`);
        lines.push(`export const ${constName} = Object.freeze([`);
        for (const r of ramps) {
            const pos =
                r.positions && !evenly(r.positions) ? `[${r.positions.map((p) => +p.toFixed(6)).join(', ')}]` : 'null';
            lines.push(`    ['${r.name}', '${r.source}', '${r.colors.join('')}', ${pos}],`);
        }
        lines.push(']);', '');
    }
    return lines.join('\n');
}

const [xmlPath, cmoceanDir, out = DEFAULT_OUT] = process.argv.slice(2);
if (!xmlPath || !cmoceanDir) {
    console.error('usage: node tools/color_ramps.mjs <symbology-style.xml> <cmocean folder> [out.js]');
    process.exit(1);
}
const qgis = qgisRamps(fs.readFileSync(xmlPath, 'utf8'));
const cmocean = CMOCEAN.map((name) => cmoceanRamp(name, fs.readFileSync(path.join(cmoceanDir, `${name}.svg`), 'utf8')));
fs.writeFileSync(
    out,
    moduleText([
        ['QGIS_RAMPS', "QGIS's default style library, in its own order", qgis],
        [
            'CMOCEAN_RAMPS',
            "cmocean's ramps for oceanography (Thyng et al. 2016), as QGIS's cpt-city catalogue has them",
            cmocean,
        ],
    ])
);
console.log(`${qgis.length} QGIS ramps, ${cmocean.length} cmocean ramps -> ${path.relative(ROOT, out)}`);
