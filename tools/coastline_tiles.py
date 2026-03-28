#!/usr/bin/env python3
"""
coastline_tiles.py — Convert HD coastlines shapefile into a tile pyramid.

Fast approach: reads all coordinates into memory, assigns segments to tiles
by point containment (no expensive OGR Intersection), simplifies with
Douglas-Peucker via OGR.

Output: data/CoastlinesHD/tiles/{z}/{x}/{y}.json
Each tile is a JSON array of linestrings: [[[lon,lat], ...], ...]
"""

import json
import math
import os
import sys
import time
from collections import defaultdict

from osgeo import ogr
ogr.UseExceptions()

# ============================================================================
# CONFIG
# ============================================================================

SHP_PATH = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'data',
                        'CoastlinesHD', 'coastlines-split-4326', 'lines.shp')
OUT_DIR  = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'data',
                        'CoastlinesHD', 'tiles')
Z_MIN = 0
Z_MAX = 9

# Douglas-Peucker tolerance in degrees per zoom
SIMPLIFY = {
    0: 0.5, 1: 0.25, 2: 0.1, 3: 0.05, 4: 0.02,
    5: 0.01, 6: 0.005, 7: 0.002, 8: 0.001, 9: 0.0005,
}

# Coordinate precision (decimal places) per zoom
PRECISION = {
    0: 2, 1: 2, 2: 3, 3: 3, 4: 4, 5: 4, 6: 5, 7: 5, 8: 6, 9: 6,
}


# ============================================================================
# TILE MATH
# ============================================================================

def lon_to_tx(lon, z):
    n = 2 ** z
    return max(0, min(n - 1, int((lon + 180.0) / 360.0 * n)))

def lat_to_ty(lat, z):
    n = 2 ** max(1, z)  # lat tiles = 2^(z-1), min 1
    ny = n // 2 if z > 0 else 1
    return max(0, min(ny - 1, int((90.0 - lat) / 180.0 * ny)))

def tile_bbox(z, x, y):
    nx = 2 ** z if z > 0 else 1
    ny = 2 ** (z - 1) if z > 0 else 1
    lon_min = x / nx * 360.0 - 180.0
    lon_max = (x + 1) / nx * 360.0 - 180.0
    lat_max = 90.0 - y / ny * 180.0
    lat_min = 90.0 - (y + 1) / ny * 180.0
    return (lon_min, lon_max, lat_min, lat_max)


# ============================================================================
# PHASE 1: Read all linestrings into memory as coordinate arrays
# ============================================================================

def read_all_features(shp_path):
    """Read shapefile, return list of coordinate arrays [[(lon,lat), ...], ...]"""
    print(f"Reading {shp_path}...")
    ds = ogr.Open(shp_path)
    layer = ds.GetLayer()
    n = layer.GetFeatureCount()
    print(f"  {n} features, extent: {layer.GetExtent()}")

    lines = []
    t0 = time.time()
    for i, feat in enumerate(layer):
        if i % 200000 == 0 and i > 0:
            print(f"  Reading: {i}/{n} ({i*100//n}%)...", flush=True)
        geom = feat.GetGeometryRef()
        if geom is None:
            continue
        pts = [(geom.GetX(j), geom.GetY(j)) for j in range(geom.GetPointCount())]
        if len(pts) >= 2:
            lines.append(pts)

    print(f"  Read {len(lines)} linestrings in {time.time()-t0:.1f}s")
    total_pts = sum(len(l) for l in lines)
    print(f"  Total points: {total_pts:,}")
    return lines


# ============================================================================
# PHASE 2: Simplify all features at each zoom level
# ============================================================================

def simplify_line(pts, tolerance):
    """Simplify using OGR's Douglas-Peucker."""
    if tolerance <= 0 or len(pts) < 3:
        return pts
    geom = ogr.Geometry(ogr.wkbLineString)
    for lon, lat in pts:
        geom.AddPoint_2D(lon, lat)
    simplified = geom.SimplifyPreserveTopology(tolerance)
    if simplified is None or simplified.GetPointCount() < 2:
        return None
    return [(simplified.GetX(i), simplified.GetY(i)) for i in range(simplified.GetPointCount())]


# ============================================================================
# PHASE 3: Assign line segments to tiles (fast point-based)
# ============================================================================

def assign_to_tiles(lines, z, precision):
    """For each tile at zoom z, collect the segments of each linestring that
    fall within the tile. Segments are split at tile boundaries."""
    tiles = defaultdict(list)  # (x,y) -> [linestring, ...]

    for pts in lines:
        if pts is None or len(pts) < 2:
            continue

        # Track current segment per tile
        active = defaultdict(list)  # (tx,ty) -> current segment points

        for lon, lat in pts:
            tx = lon_to_tx(lon, z)
            ty = lat_to_ty(lat, z)
            key = (tx, ty)
            rlon = round(lon, precision)
            rlat = round(lat, precision)
            active[key].append((rlon, rlat))

        # Flush all active segments
        for key, seg in active.items():
            if len(seg) >= 2:
                tiles[key].append(seg)

    return tiles


def assign_to_tiles_split(lines, z, precision):
    """Assign lines to tiles, splitting at tile boundary crossings.
    Each point goes to the tile it falls in; when consecutive points
    are in different tiles, both tiles get a copy of both points
    to ensure continuity at tile edges."""
    tiles = defaultdict(list)

    for pts in lines:
        if pts is None or len(pts) < 2:
            continue

        # For each consecutive pair, assign to both source and dest tiles
        segments = defaultdict(list)  # (tx,ty) -> current run of points

        prev_key = None
        for lon, lat in pts:
            tx = lon_to_tx(lon, z)
            ty = lat_to_ty(lat, z)
            key = (tx, ty)
            rlon = round(lon, precision)
            rlat = round(lat, precision)

            if prev_key is not None and key != prev_key:
                # Tile boundary crossing: close previous segment with this point
                segments[prev_key].append((rlon, rlat))
                # Flush previous tile's segment
                seg = segments[prev_key]
                if len(seg) >= 2:
                    tiles[prev_key].append(seg)
                segments[prev_key] = []
                # Start new segment in new tile with this point
                segments[key] = [(rlon, rlat)]
            else:
                segments[key].append((rlon, rlat))

            prev_key = key

        # Flush remaining segments
        for key, seg in segments.items():
            if len(seg) >= 2:
                tiles[key].append(seg)

    return tiles


# ============================================================================
# MAIN
# ============================================================================

def main():
    t0 = time.time()

    # Phase 1: Read all features
    all_lines = read_all_features(SHP_PATH)

    os.makedirs(OUT_DIR, exist_ok=True)
    total_tiles = 0

    for z in range(Z_MIN, Z_MAX + 1):
        zt0 = time.time()
        tol = SIMPLIFY.get(z, 0)
        prec = PRECISION.get(z, 5)
        print(f"\n=== Zoom {z}: tol={tol}°, precision={prec} decimals ===")

        # Simplify
        print(f"  Simplifying {len(all_lines)} lines...", flush=True)
        st0 = time.time()
        simplified = []
        for i, line in enumerate(all_lines):
            if i % 200000 == 0 and i > 0:
                print(f"    {i}/{len(all_lines)}...", flush=True)
            s = simplify_line(line, tol)
            if s and len(s) >= 2:
                simplified.append(s)
        print(f"  Simplified to {len(simplified)} lines in {time.time()-st0:.1f}s")

        # Assign to tiles
        print(f"  Assigning to tiles...", flush=True)
        at0 = time.time()
        tile_data = assign_to_tiles_split(simplified, z, prec)
        print(f"  {len(tile_data)} non-empty tiles in {time.time()-at0:.1f}s")

        # Write tiles
        z_dir = os.path.join(OUT_DIR, str(z))
        os.makedirs(z_dir, exist_ok=True)
        written = 0
        total_size = 0
        for (tx, ty), linestrings in tile_data.items():
            x_dir = os.path.join(z_dir, str(tx))
            os.makedirs(x_dir, exist_ok=True)
            path = os.path.join(x_dir, f'{ty}.json')
            with open(path, 'w') as f:
                json.dump(linestrings, f, separators=(',', ':'))
            total_size += os.path.getsize(path)
            written += 1

        total_tiles += written
        elapsed = time.time() - zt0
        avg_size = total_size / max(1, written)
        print(f"  Written {written} tiles ({total_size/1024/1024:.1f} MB, avg {avg_size/1024:.1f} KB) in {elapsed:.1f}s")

    # Write metadata
    meta = {
        'format': 'coastline-tiles',
        'version': '1.0',
        'source': 'OpenStreetMap coastlines (osmdata.openstreetmap.de)',
        'license': 'ODbL',
        'date': '2026-03-28',
        'zoomRange': [Z_MIN, Z_MAX],
        'tileScheme': '{z}/{x}/{y}.json',
        'totalTiles': total_tiles,
    }
    with open(os.path.join(OUT_DIR, 'metadata.json'), 'w') as f:
        json.dump(meta, f, indent=2)

    elapsed = time.time() - t0
    print(f"\nDone! {total_tiles} tiles, {elapsed:.0f}s total")
    print(f"Output: {OUT_DIR}")


if __name__ == '__main__':
    main()
