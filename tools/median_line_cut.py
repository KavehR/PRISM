#!/usr/bin/env python3
"""
median_line_cut.py - A grid's data kept on one country's side of the median line with its neighbour (Kaveh 2026-11-26,
"Cut at the Spain line": Ifremer's Capbreton grid may be redistributed in French waters only, its data in Spanish
waters only with Spain's permission). Each pixel with data is kept when it lies nearer the kept side's coast than the
other's by at least --margin km (the median line, the margin on the kept side); the others become no data. The coasts
are PRISM's HD coastline tiles (OpenStreetMap, data/CoastlinesHD/tiles, level 9) around the grid, split at the land
border's longitude where it meets the sea (the Bidasoa's mouth, 1.785 W: Spain west of it, France east): a coast that
runs on each side of its border point, as the Bay of Biscay's corner. The grid keeps its projection, type and no-data
value; tools/dem_tiles.py --source reads the copy.

Usage:
  python -I tools/median_line_cut.py D:/.../Synthese_CapbretonFr_40m_BATHY.tif --border -1.785 --keep east \\
      --margin 2 --out D:/PRISM_Bathymetry/derived/capbreton/Synthese_CapbretonFr_40m_BATHY_FR.tif

License: MIT
"""

import argparse
import json
import math
import os

import numpy as np

TILE_DEG = 360 / 512  # a level-9 coastline tile's side (lon tiles 2^9, lat tiles 2^8, from 180 W and 90 N)


def coast_points(folder, west, east, south, north):
    """The coast's points (lon, lat) of the level-9 tiles over the box"""
    pts = []
    for x in range(int((west + 180) // TILE_DEG), int((east + 180) // TILE_DEG) + 1):
        for y in range(int((90 - north) // TILE_DEG), int((90 - south) // TILE_DEG) + 1):
            path = os.path.join(folder, '9', str(x), f'{y}.json')
            if os.path.exists(path):
                with open(path, encoding='utf-8') as f:
                    for line in json.load(f):
                        pts.extend(line)
    return np.array(pts, dtype=np.float64).reshape(-1, 2)


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument('grid')
    ap.add_argument('--coast', default='data/CoastlinesHD/tiles', help='the HD coastline tiles folder')
    ap.add_argument('--border', type=float, required=True, help="the land border's longitude at the sea")
    ap.add_argument('--keep', choices=('east', 'west'), required=True, help="the side whose coast's waters are kept")
    ap.add_argument('--margin', type=float, default=2.0, help='km nearer the kept coast than the other, at least')
    ap.add_argument('--reach', type=float, default=0.5, help='degrees of coast looked at around the grid')
    ap.add_argument('--out', required=True)
    args = ap.parse_args()
    import rasterio
    from rasterio.warp import transform
    from scipy.spatial import cKDTree

    with rasterio.open(args.grid) as ds:
        profile = ds.profile
        a = ds.read(1)
        nodata = ds.nodata
        valid = np.isfinite(a) if nodata is None else (a != nodata) & np.isfinite(a)
        rows, cols = np.nonzero(valid)
        xs, ys = rasterio.transform.xy(ds.transform, rows, cols)
        lon, lat = transform(ds.crs, 'EPSG:4326', np.asarray(xs), np.asarray(ys))
    lon, lat = np.asarray(lon), np.asarray(lat)
    r = args.reach
    coast = coast_points(args.coast, lon.min() - r, lon.max() + r, lat.min() - r, lat.max() + r)
    lat0 = math.radians(float(lat.mean()))

    def km(lo, la):
        return np.column_stack((lo * 111.32 * math.cos(lat0), la * 110.57))

    west = coast[coast[:, 0] < args.border]
    east = coast[coast[:, 0] >= args.border]
    if not len(west) or not len(east):
        raise SystemExit(f'coast points: {len(west)} west, {len(east)} east of {args.border}: no border here')
    kept_coast, other_coast = (east, west) if args.keep == 'east' else (west, east)
    here = km(lon, lat)
    d_keep = cKDTree(km(*kept_coast.T)).query(here)[0]
    d_other = cKDTree(km(*other_coast.T)).query(here)[0]
    keep = d_other - d_keep >= args.margin
    fill = nodata if nodata is not None else np.nan
    out = a.copy()
    out[rows[~keep], cols[~keep]] = fill
    os.makedirs(os.path.dirname(os.path.abspath(args.out)), exist_ok=True)
    profile.update(compress='lzw')
    with rasterio.open(args.out, 'w', **profile) as dst:
        dst.write(out, 1)
    gone = ~keep
    print(f'{len(coast)} coast points ({len(west)} west, {len(east)} east of {args.border}); '
          f'{int(keep.sum())} pixels kept, {int(gone.sum())} cut'
          + (f' (lon {lon[gone].min():.3f}..{lon[gone].max():.3f}, lat {lat[gone].min():.3f}..{lat[gone].max():.3f})'
             if gone.any() else ''))
    print(f'wrote {args.out}')


if __name__ == '__main__':
    main()
