/**
 * The marine litter drift's run (tools/litter/run.mjs, Examples > C3): its particles over the outlets as their
 * emissions (each particle the same mass, the outlets in turn as their emissions add up), each outlet's spread
 * through the year at midnight (every particle's daily records on the same days); its random numbers repeat with
 * their seed (the run is the same each time).
 */
import { test, expect } from '@playwright/test';
import { MODEL, generator, releases } from '../../tools/litter/run.mjs';

const OUTLETS = [{ tonnes: 600 }, { tonnes: 300 }, { tonnes: 90 }, { tonnes: 9 }, { tonnes: 1 }];

test('particles over the outlets as their emissions, each the same mass, released at midnight through the year', () => {
    const rel = releases(OUTLETS, 100, 2025, MODEL.dtSeconds, generator(1));
    expect(rel.list).toHaveLength(100);
    expect(rel.total).toBe(1000);
    expect(rel.tonnesPerParticle).toBe(10);
    const per = OUTLETS.map((_, i) => rel.list.filter((r) => r.outlet === i).length);
    expect(per.slice(0, 3)).toEqual([60, 30, 9]);
    expect(per[3] + per[4]).toBe(1);
    const stepsPerDay = 86400 / MODEL.dtSeconds;
    expect(rel.yearSteps).toBe(365 * stepsPerDay);
    for (const r of rel.list) {
        expect(r.step % stepsPerDay).toBe(0);
        expect(r.step).toBeGreaterThanOrEqual(0);
        expect(r.step).toBeLessThan(rel.yearSteps);
    }
    // In release order, the year spread evenly: the first outlet's 60 about a week apart
    const days = rel.list.filter((r) => r.outlet === 0).map((r) => r.step / stepsPerDay);
    expect(Math.max(...days) - Math.min(...days)).toBeGreaterThan(350);
    expect(rel.list.every((r, k) => k === 0 || r.step >= rel.list[k - 1].step)).toBe(true);
});

test('the run repeats with its seed', () => {
    const a = generator(2025);
    const b = generator(2025);
    const draws = (g) => Array.from({ length: 5 }, () => [g.uniform(), g.normal()]);
    expect(draws(a)).toEqual(draws(b));
    // Normal draws: about mean 0, variance 1
    const g = generator(7);
    const n = Array.from({ length: 20000 }, () => g.normal());
    const mean = n.reduce((s, x) => s + x, 0) / n.length;
    const variance = n.reduce((s, x) => s + (x - mean) ** 2, 0) / n.length;
    expect(Math.abs(mean)).toBeLessThan(0.03);
    expect(Math.abs(variance - 1)).toBeLessThan(0.05);
});

test('the model is Kaandorp et al. 2020’s: diffusivity 10 m²/s, beaching after 24 days in the cells next to land', () => {
    expect(MODEL).toMatchObject({ year: 2025, diffusivity: 10, beachDays: 24, recordDays: 1 });
});
