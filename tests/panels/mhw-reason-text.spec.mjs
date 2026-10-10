/**
 * F16b regression: the MEDSEA Marine Heat Waves reasons (daily temperature,
 * salinity) use a real em dash, not the mis-encoded "â€”". They travel in
 * the MEDSEA bundle files (H02).
 */
import fs from 'node:fs';
import { test, expect } from '@playwright/test';

const reason = (key) =>
    JSON.parse(fs.readFileSync(`data/bundles/${key}.json`, 'utf-8')).entries[0].source.dataMetadata.marineHeatwave
        .reason;

test('MEDSEA MHW reasons are correctly encoded', () => {
    const reasons = [reason('medseaDaily'), reason('medseaDailySalinity')];
    expect(reasons[0]).toContain('flipsY — not a local observational series');
    expect(reasons[1]).toBe('Salinity (so) — not a temperature variable');
    expect(reasons.join(' ')).not.toContain('â€');
});
