#!/usr/bin/env python3
"""
xyz_to_grid.py - Points (x y z, one a line: a survey's soundings or a DTM exported as points) gridded into a GeoTIFF
that tools/dem_tiles.py --source reads (Kaveh 2026-11-26, the Multi-source Bathymetry Mosaic's Spartel survey: SEANOE's
.xyz in UTM zone 29N, its points about 1 m apart, its DTM stated at 15 m).

Each cell takes the median of the points inside it; a cell with fewer than --min-points has no data (NaN). Lines that
are not three numbers are skipped and counted, and points outside --bounds (the grid's own coordinates: a corrupt
line's glued numbers) or --zrange (its values) are dropped. Read in blocks: a file of tens of millions of points needs
little memory.

Usage:
  python -I tools/xyz_to_grid.py D:/PRISM_Bathymetry/downloads/ifremer/spartel/123070.xyz \\
      --crs EPSG:32629 --cell 15 --bounds 740000 780000 3940000 3975000 --zrange -600 -40 \\
      --out D:/PRISM_Bathymetry/downloads/ifremer/spartel/spartel_15m.tif

License: MIT
"""

import argparse
import math

import numpy as np


def blocks(path, size=8_000_000):
    """The file's points, a block of lines at a time: (x, y, z) arrays and the count of lines skipped"""
    with open(path, 'rb') as f:
        rest = b''
        while True:
            chunk = f.read(size * 40)
            if not chunk:
                break
            chunk = rest + chunk
            cut = chunk.rfind(b'\n')
            rest, chunk = chunk[cut + 1:], chunk[:cut]
            yield parse(chunk)
        if rest.strip():
            yield parse(rest)


def parse(chunk):
    xs, ys, zs = [], [], []
    bad = 0
    for line in chunk.split(b'\n'):
        p = line.split()
        if len(p) != 3:
            bad += bool(line.strip())
            continue
        try:
            x, y, z = float(p[0]), float(p[1]), float(p[2])
        except ValueError:
            bad += 1
            continue
        xs.append(x)
        ys.append(y)
        zs.append(z)
    return np.array(xs), np.array(ys), np.array(zs, dtype=np.float32), bad


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument('xyz')
    ap.add_argument('--crs', required=True, help="the points' coordinate system (EPSG:32629: WGS 84 / UTM zone 29N)")
    ap.add_argument('--cell', type=float, required=True, help='cell size, in the coordinates\' unit')
    ap.add_argument('--bounds', type=float, nargs=4, required=True, metavar=('XMIN', 'XMAX', 'YMIN', 'YMAX'),
                    help='points outside are dropped (corrupt lines)')
    ap.add_argument('--zrange', type=float, nargs=2, metavar=('ZMIN', 'ZMAX'),
                    help="points whose value lies outside are dropped (a corrupt line's glued digits: Spartel's -17,304 m)")
    ap.add_argument('--min-points', type=int, default=1)
    ap.add_argument('--out', required=True)
    args = ap.parse_args()
    import rasterio
    from rasterio.transform import from_origin

    x0, x1, y0, y1 = args.bounds
    c = args.cell
    cols = int(math.ceil((x1 - x0) / c))
    rows = int(math.ceil((y1 - y0) / c))
    # Per cell its points' depths, gathered block by block (a cell's median needs all of them)
    cells = {}
    kept = dropped = skipped = 0
    for x, y, z, bad in blocks(args.xyz):
        skipped += bad
        ok = (x >= x0) & (x < x1) & (y >= y0) & (y < y1) & np.isfinite(z)
        if args.zrange:
            ok &= (z >= args.zrange[0]) & (z <= args.zrange[1])
        dropped += int((~ok).sum())
        x, y, z = x[ok], y[ok], z[ok]
        kept += len(z)
        if not len(z):
            continue
        k = (np.floor((y1 - y) / c).astype(np.int64) * cols + np.floor((x - x0) / c).astype(np.int64))
        order = np.argsort(k, kind='stable')
        k, z = k[order], z[order]
        starts = np.flatnonzero(np.r_[True, k[1:] != k[:-1]])
        for i, s in enumerate(starts):
            e = starts[i + 1] if i + 1 < len(starts) else len(k)
            cells.setdefault(int(k[s]), []).append(z[s:e])
        print(f'{kept} points kept, {dropped} outside the bounds, {skipped} lines skipped, {len(cells)} cells', flush=True)
    grid = np.full(rows * cols, np.nan, dtype=np.float32)
    for key, parts in cells.items():
        v = np.concatenate(parts) if len(parts) > 1 else parts[0]
        if len(v) >= args.min_points:
            grid[key] = np.median(v)
    grid = grid.reshape(rows, cols)
    with rasterio.open(args.out, 'w', driver='GTiff', width=cols, height=rows, count=1, dtype='float32',
                       crs=args.crs, transform=from_origin(x0, y1, c, c), nodata=float('nan'), compress='deflate') as ds:
        ds.write(grid, 1)
    v = grid[np.isfinite(grid)]
    print(f'wrote {args.out}: {cols} x {rows} cells of {c}, {v.size} with data, {v.min():.1f} .. {v.max():.1f}')


if __name__ == '__main__':
    main()
