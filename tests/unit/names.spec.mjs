/**
 * The Names layers' rows (src/modules/names/families.js, Kaveh 2026-11-10):
 * every seafloor name in exactly one of the nine families, every place kind
 * a row, and the names bundle one entry per row, in its Outliner folder.
 */
import { test, expect } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
    PLACES_FILE,
    PLACE_KINDS,
    SEAFLOOR_FAMILIES,
    SEAFLOOR_FILE,
    familyOfTerm,
    rowOf,
} from '../../src/modules/names/families.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = (rel) => JSON.parse(fs.readFileSync(path.join(ROOT, rel), 'utf-8'));

test('every seafloor name is in exactly one family', () => {
    const f = read(SEAFLOOR_FILE);
    const listed = SEAFLOOR_FAMILIES.flatMap((family) => family.terms);
    expect(new Set(listed).size, 'a term in two families').toBe(listed.length);
    expect(
        listed.filter((t) => !f.terms.includes(t)),
        'terms the file lacks'
    ).toEqual([]);
    expect(
        f.terms.filter((t) => !familyOfTerm(t)),
        'terms in no family'
    ).toEqual([]);
    const counts = Object.fromEntries(SEAFLOOR_FAMILIES.map((family) => [family.id, 0]));
    for (const t of f.term) counts[familyOfTerm(f.terms[t])]++;
    expect(Object.values(counts).reduce((a, b) => a + b, 0)).toBe(f.count);
    expect(Object.entries(counts).filter(([, n]) => n === 0)).toEqual([]);
});

test('every place kind is a row', () => {
    const p = read(PLACES_FILE);
    expect([...p.kinds].sort()).toEqual(PLACE_KINDS.map((k) => k.id).sort());
});

test('the names bundle has one entry per row, in its folder', () => {
    const bundle = read('data/bundles/names.json');
    const rows = bundle.entries.map((e) => ({
        id: e.id,
        type: e.type,
        name: e.name,
        group: e.source.dataMetadata.group,
        row: rowOf(e.source.dataSource),
    }));
    expect(rows.filter((r) => r.type !== 'names' || !r.row).map((r) => r.id)).toEqual([]);
    expect(new Set(rows.map((r) => r.id)).size).toBe(rows.length);
    expect(rows.map((r) => `${r.row.file}:${r.row.show}`).sort()).toEqual(
        [
            ...PLACE_KINDS.map((k) => `${PLACES_FILE}:${k.id}`),
            ...SEAFLOOR_FAMILIES.map((family) => `${SEAFLOOR_FILE}:${family.id}`),
        ].sort()
    );
    for (const r of rows) {
        expect(r.name, r.id).toBe(r.row.label);
        expect(r.group, r.id).toBe(r.row.file === PLACES_FILE ? 'Places' : 'Seafloor features');
    }
});
