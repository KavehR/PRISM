/**
 * F18: depth readouts invert depthToTexFrac through the volume's own levels
 * (km for UU-P07, metres for MEDSEA and streamed volumes, told apart by the
 * S8 metre bounds), in km positive down.
 */
import { test, expect } from '@playwright/test';
import { depthToTexFrac, texFracToDepth, volumeDepthKm } from '../../src/utils/depthMapping.js';

const UUP07 = [
    5, 15, 27.5, 52.5, 90, 135, 185, 235, 285, 335, 385, 440, 500, 562.5, 627.5, 710, 810, 920, 1040, 1175, 1325, 1500,
    1700, 1900, 2100, 2300, 2480, 2650, 2815.5,
];

test('texFracToDepth inverts depthToTexFrac at and between the levels', () => {
    UUP07.forEach((d, i) => expect(texFracToDepth(i / (UUP07.length - 1), UUP07)).toBe(d));
    for (const d of [7, 100, 457.9, 530, 1234.5, 2700]) {
        expect(texFracToDepth(depthToTexFrac(d, UUP07), UUP07)).toBeCloseTo(d, 9);
    }
    expect(texFracToDepth(-0.2, UUP07)).toBe(5);
    expect(texFracToDepth(1.2, UUP07)).toBe(2815.5);
});

test('volumeDepthKm reads each volume in its own units', () => {
    const uu = { _depthLevels: UUP07, dataMetadata: { bounds: { depth: [-5000, -2815000] } } };
    // Mid-volume is the 627.5 km layer (the old linear readout said 1402.75).
    expect(volumeDepthKm(uu, 0.5)).toBe(627.5);
    expect(volumeDepthKm(uu, 0)).toBe(5);
    expect(volumeDepthKm(uu, 1)).toBe(2815.5);
    expect(volumeDepthKm(uu, -0.1)).toBeCloseTo(5 - 0.1 * 2810.5, 9);

    const metres = { _depthLevels: [1, 10, 100, 1000, 5000], dataMetadata: { bounds: { depth: [-1, -5000] } } };
    expect(volumeDepthKm(metres, 0.5)).toBeCloseTo(0.1, 12);
    expect(volumeDepthKm(metres, 1)).toBeCloseTo(5, 12);

    const km = { _depthLevels: [0, 1, 5], dataMetadata: { bounds: { depth: [0, -5000] } } };
    expect(volumeDepthKm(km, 1)).toBe(5);

    const boundsOnly = { dataMetadata: { bounds: { depth: [0, -5000] } } };
    expect(volumeDepthKm(boundsOnly, 0.5)).toBe(2.5);
    expect(volumeDepthKm(undefined, 0)).toBe(5);
    expect(volumeDepthKm(undefined, 1)).toBe(2815.5);
});
