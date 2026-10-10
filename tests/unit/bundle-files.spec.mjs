/**
 * The data shipped with PRISM is described by bundle files (H02):
 * data/bundles/<key>.json, a label and saved-project entries. Every dataset
 * the app knows by its source (BundledData.js) is exactly one entry, no two
 * entries read the same data, and every bundle step older files and the
 * examples name loads bundle files.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { test, expect } from '@playwright/test';
import { unzipSync } from 'fflate';
import { BUNDLED, fits } from '../../src/app/BundledData.js';
import { BUNDLE_FORMAT, OLDER_STEPS } from '../../src/app/Bundles.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const DIR = path.join(ROOT, 'data/bundles');
const read = (file) => JSON.parse(fs.readFileSync(file, 'utf-8'));
const bundles = Object.fromEntries(
    fs
        .readdirSync(DIR)
        .filter((f) => f.endsWith('.json'))
        .map((f) => [f.slice(0, -5), read(path.join(DIR, f))])
);
const entries = Object.entries(bundles).flatMap(([key, b]) => b.entries.map((entry) => ({ key, entry })));

/** The bundle steps of an example file (JSON, or a project ZIP's manifest). */
function exampleSteps(file) {
    const bytes = fs.readFileSync(file);
    const doc =
        bytes[0] === 0x50 && bytes[1] === 0x4b
            ? JSON.parse(new TextDecoder().decode(unzipSync(new Uint8Array(bytes))['manifest.json']))
            : JSON.parse(bytes.toString('utf-8'));
    return (doc.recipes || []).filter((r) => r.step.startsWith('bundle.')).map((r) => r.step.slice(7));
}

test('bundle files are saved-project entries with a label', () => {
    expect(Object.keys(bundles).length).toBeGreaterThan(0);
    for (const [key, b] of Object.entries(bundles)) {
        expect(b.format, key).toBe(BUNDLE_FORMAT);
        expect(typeof b.label, key).toBe('string');
        expect(b.entries.length, key).toBeGreaterThan(0);
        for (const e of b.entries) {
            expect(typeof e.type, key).toBe('string');
            expect(typeof e.source?.dataSource?.type, `${key} ${e.name}`).toBe('string');
            expect(typeof e.state?.visible, `${key} ${e.name}`).toBe('boolean');
        }
        for (const list of b.lists || []) {
            expect(typeof list.type, key).toBe('string');
            expect(list.path, key).toMatch(/^data\//);
        }
    }
});

test('every bundled dataset is one entry, known by its source', () => {
    for (const [key, pattern] of Object.entries(BUNDLED)) {
        const matches = entries.filter(({ entry }) => fits(entry.source, pattern));
        expect(matches.length, key).toBe(1);
    }
});

test('no two entries read the same data', () => {
    const seen = new Map();
    for (const { key, entry } of entries) {
        const source = JSON.stringify([entry.source.dataSource, entry.source.wmsMetadata?.layerName]);
        expect(seen.get(source), `${key} ${entry.name} = ${seen.get(source)}`).toBeUndefined();
        seen.set(source, `${key} ${entry.name}`);
    }
});

test('every bundle step of older files and the examples names bundle files', () => {
    const examples = path.join(ROOT, 'data/examples');
    const steps = new Set([
        ...Object.keys(OLDER_STEPS),
        ...fs.readdirSync(examples).flatMap((f) => (f.endsWith('.prism') ? exampleSteps(path.join(examples, f)) : [])),
        // Older project files (RecipeSerializer.resolveBundleKey)
        ...['medsea', 'medseaDaily', 'medseaDailySalinity', 'gebco', 'iho', 'tropicalSignals'],
        ...['medseaCurrents', 'medseaCurrents3mo', 'medseaCurrentsHiRes', 'usgsEarthquakes', 'maloGSA', 'maloSqualus'],
    ]);
    for (const step of steps) {
        for (const key of OLDER_STEPS[step]?.bundles || [step]) expect(bundles[key], `bundle.${step}`).toBeDefined();
    }
});
