/**
 * A tile of PRISM's overlay grid cut from a tile set kept on another grid
 * (src/rendering/renderers/tileGrid.js; Kaveh 2026-11-12, "Our own copy":
 * NASA's Blue Marble kept as GIBS's WMTS serves it, tools/bluemarble.mjs):
 * the level as fine as the tile's pixels, the set's tiles under it and where
 * each is drawn, the whole tile covered at every zoom.
 */
import { test, expect } from '@playwright/test';
import { gridLevel, gridPieces, gridTilePath } from '../../src/rendering/renderers/tileGrid.js';
import { GRID, gridTiles } from '../../tools/bluemarble.mjs';

/** An overlay tile's box (WMSOverlayRenderer._tilesForBounds): 2^z × 2^(z−1) tiles from 180°W 90°N. */
function overlayBox(z, x, y) {
    const lon = 360 / 2 ** z,
        lat = 180 / Math.max(1, 2 ** (z - 1));
    return { west: -180 + x * lon, east: -180 + (x + 1) * lon, south: 90 - (y + 1) * lat, north: 90 - y * lat };
}

test("GIBS's 500m set: 8 levels of 512 px tiles, 17,073 in all, each level twice as fine", () => {
    expect(GRID.matrices).toHaveLength(8);
    expect(gridTiles([0, 1, 2, 3, 4, 5, 6, 7])).toHaveLength(2 + 6 + 15 + 50 + 200 + 800 + 3200 + 12800);
    // A level's tiles cover the world: 288 / 2^n degrees each
    GRID.matrices.forEach(([cols, rows], n) => {
        const span = GRID.span0 / 2 ** n;
        expect(cols * span).toBeGreaterThanOrEqual(360);
        expect(rows * span).toBeGreaterThanOrEqual(180);
        expect((cols - 1) * span).toBeLessThan(360);
        expect((rows - 1) * span).toBeLessThan(180);
    });
    expect(gridTilePath(GRID, 7, 40, 80)).toBe('data/BlueMarble/500m/7/40/80.jpg');
});

test("an overlay tile of level z takes the set's level z − 1 (as fine as its pixels), the finest past it", () => {
    for (let z = 0; z <= 10; z++) {
        const n = gridLevel(GRID, 360 / 2 ** z / 256);
        expect(n, `z ${z}`).toBe(Math.min(7, Math.max(0, z - 1)));
        // Its pixels at least as fine as the tile's (unless the set has none finer)
        if (n < 7) expect(GRID.span0 / 2 ** n / 512).toBeLessThanOrEqual(360 / 2 ** z / 256);
    }
});

test("its pieces: the set's tiles under it, drawn where they lie on whole pixels, the whole tile covered at every zoom, neighbours sharing their edges", () => {
    // Level 3's first tile (180°W–135°W, 90°N–45°N): one level-2 tile of 72° (409.6 px), from its corner
    const one = gridPieces(GRID, overlayBox(3, 0, 0), 256, 256);
    expect(one).toEqual([{ level: 2, row: 0, col: 0, x: 0, y: 0, w: 410, h: 410 }]);
    // The next (135°W–90°W) straddles two of them, meeting at 108°W (153.6 px) on one pixel edge (no seam)
    const two = gridPieces(GRID, overlayBox(3, 1, 0), 256, 256);
    expect(two.map((p) => [p.level, p.row, p.col])).toEqual([
        [2, 0, 0],
        [2, 0, 1],
    ]);
    expect(two[1].x).toBe(Math.round(((-108 + 135) * 256) / 45));
    expect(two[0].x + two[0].w).toBe(two[1].x);
    // Every tile of a few levels: at most 2 × 2 pieces, each over it, together covering it
    for (const z of [0, 1, 2, 4, 6, 8, 9]) {
        const nx = 2 ** z,
            ny = Math.max(1, 2 ** (z - 1));
        for (let x = 0; x < nx; x += Math.max(1, nx >> 3)) {
            for (let y = 0; y < ny; y += Math.max(1, ny >> 2)) {
                const pieces = gridPieces(GRID, overlayBox(z, x, y), 256, 256);
                expect(pieces.length, `${z}/${x}/${y}`).toBeGreaterThan(0);
                expect(pieces.length, `${z}/${x}/${y}`).toBeLessThanOrEqual(4);
                let left = Infinity,
                    top = Infinity,
                    right = -Infinity,
                    bottom = -Infinity;
                for (const p of pieces) {
                    const [cols, rows] = GRID.matrices[p.level];
                    expect(p.col).toBeLessThan(cols);
                    expect(p.row).toBeLessThan(rows);
                    expect([p.x, p.y, p.w, p.h].every(Number.isInteger), `${z}/${x}/${y} whole pixels`).toBe(true);
                    // The next column's piece starts where this one ends, the next row's below it
                    const east = pieces.find((q) => q.row === p.row && q.col === p.col + 1);
                    if (east) expect(east.x).toBe(p.x + p.w);
                    const south = pieces.find((q) => q.col === p.col && q.row === p.row + 1);
                    if (south) expect(south.y).toBe(p.y + p.h);
                    expect(p.x).toBeLessThan(256);
                    expect(p.y).toBeLessThan(256);
                    expect(p.x + p.w).toBeGreaterThan(0);
                    expect(p.y + p.h).toBeGreaterThan(0);
                    left = Math.min(left, p.x);
                    top = Math.min(top, p.y);
                    right = Math.max(right, p.x + p.w);
                    bottom = Math.max(bottom, p.y + p.h);
                }
                expect(left, `${z}/${x}/${y}`).toBeLessThanOrEqual(1e-6);
                expect(top, `${z}/${x}/${y}`).toBeLessThanOrEqual(1e-6);
                expect(right, `${z}/${x}/${y}`).toBeGreaterThanOrEqual(256 - 1e-6);
                expect(bottom, `${z}/${x}/${y}`).toBeGreaterThanOrEqual(256 - 1e-6);
            }
        }
    }
});
