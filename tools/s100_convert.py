#!/usr/bin/env python3
"""
s100_convert.py — Convert IHO S-100 HDF5 datasets to PRISM intermediate format.

Supports:
  S-102  Bathymetric Surface     → static depth grid
  S-104  Water Level Information → time-series scalar grid
  S-111  Surface Currents        → time-series vector grid (speed + direction)

Each produces:
  {name}.bin   — Float32 data (static or time-stepped)
  {name}.json  — Metadata (bounds, grid, time steps, stats)

Usage:
    python s100_convert.py <INPUT_DIR> [--output-dir <DIR>]

Scans INPUT_DIR recursively for .H5/.h5 files, detects format, converts.
"""

import h5py
import numpy as np
import json
import os
import sys


FILL_VALUE_S102 = 1_000_000.0
NO_DATA = -9999.0


def detect_format(f):
    """Detect S-100 product type from HDF5 root groups."""
    if 'BathymetryCoverage' in f:
        return 's102'
    if 'SurfaceCurrent' in f:
        return 's111'
    if 'WaterLevel' in f:
        return 's104'
    return None


# ========================================================================
# S-102 BATHYMETRIC SURFACE
# ========================================================================

def convert_s102_tile(f):
    """Read a single S-102 tile. Returns (depth_array, meta)."""
    grp = f['BathymetryCoverage/BathymetryCoverage.01']
    vals = f['BathymetryCoverage/BathymetryCoverage.01/Group_001/values']
    depth = vals['depth'][:].astype(np.float32)
    depth[depth >= FILL_VALUE_S102] = np.nan

    return depth, {
        'west': float(grp.attrs['westBoundLongitude'][0]),
        'east': float(grp.attrs['eastBoundLongitude'][0]),
        'south': float(grp.attrs['southBoundLatitude'][0]),
        'north': float(grp.attrs['northBoundLatitude'][0]),
        'originLat': float(grp.attrs['gridOriginLatitude'][0]),
        'originLon': float(grp.attrs['gridOriginLongitude'][0]),
        'spacingLat': float(grp.attrs['gridSpacingLatitudinal'][0]),
        'spacingLon': float(grp.attrs['gridSpacingLongitudinal'][0]),
        'nLat': int(grp.attrs['numPointsLatitudinal'][0]),
        'nLon': int(grp.attrs['numPointsLongitudinal'][0]),
    }


def merge_s102(tiles):
    """Merge S-102 tiles into a mosaic."""
    west = min(t[1]['west'] for t in tiles)
    east = max(t[1]['east'] for t in tiles)
    south = min(t[1]['south'] for t in tiles)
    north = max(t[1]['north'] for t in tiles)
    spacingLat = min(t[1]['spacingLat'] for t in tiles)
    spacingLon = min(t[1]['spacingLon'] for t in tiles)
    nLon = round((east - west) / spacingLon)
    nLat = round((north - south) / spacingLat)

    mosaic = np.full((nLat, nLon), np.nan, dtype=np.float32)
    for depth, meta in tiles:
        c0 = round((meta['originLon'] - west) / spacingLon)
        r0 = round((meta['originLat'] - south) / spacingLat)
        th, tw = depth.shape
        r1 = min(nLat, r0 + th)
        c1 = min(nLon, c0 + tw)
        tr1, tc1 = r1 - r0, c1 - c0
        valid = ~np.isnan(depth[:tr1, :tc1])
        mosaic[r0:r1, c0:c1][valid] = depth[:tr1, :tc1][valid]

    return mosaic, {
        'west': west, 'east': east, 'south': south, 'north': north,
        'spacingLat': spacingLat, 'spacingLon': spacingLon,
        'nLat': nLat, 'nLon': nLon,
    }


def write_s102(tiles, output_path):
    """Convert S-102 tiles to PRISM format."""
    mosaic, meta = merge_s102(tiles)
    valid = mosaic[~np.isnan(mosaic)]
    output = mosaic.copy()
    output[np.isnan(output)] = NO_DATA

    with open(output_path + '.bin', 'wb') as f:
        f.write(output.tobytes())

    metadata = {
        'format': 's102',
        'version': '1.0',
        'productSpecification': 'INT.IHO.S-102.3.0.0',
        'bounds': {'west': meta['west'], 'east': meta['east'],
                   'south': meta['south'], 'north': meta['north']},
        'grid': {'nLon': meta['nLon'], 'nLat': meta['nLat'],
                 'spacingLon': meta['spacingLon'], 'spacingLat': meta['spacingLat']},
        'depth': {
            'min': float(np.min(valid)) if len(valid) else 0,
            'max': float(np.max(valid)) if len(valid) else 0,
            'mean': float(np.mean(valid)) if len(valid) else 0,
            'validPixels': int(len(valid)),
            'totalPixels': int(mosaic.size),
            'coverage': float(len(valid) / mosaic.size),
        },
        'noDataValue': NO_DATA,
        'dataType': 'float32',
        'byteOrder': 'little-endian',
    }

    with open(output_path + '.json', 'w') as f:
        json.dump(metadata, f, indent=2)

    sz = os.path.getsize(output_path + '.bin')
    print(f"  -> {output_path}.bin ({sz:,} bytes) + .json")
    return metadata


# ========================================================================
# S-111 SURFACE CURRENTS
# ========================================================================

def convert_s111(f, output_path):
    """Convert S-111 to PRISM time-series format."""
    grp = f['SurfaceCurrent/SurfaceCurrent.01']
    nLat = int(grp.attrs['numPointsLatitudinal'])
    nLon = int(grp.attrs['numPointsLongitudinal'])
    nTimes = int(grp.attrs['numberOfTimes'])
    interval = int(grp.attrs['timeRecordInterval'])

    meta = {
        'west': float(grp.attrs['gridOriginLongitude']),
        'south': float(grp.attrs['gridOriginLatitude']),
        'spacingLat': float(grp.attrs['gridSpacingLatitudinal']),
        'spacingLon': float(grp.attrs['gridSpacingLongitudinal']),
        'nLat': nLat, 'nLon': nLon,
    }
    meta['east'] = meta['west'] + meta['spacingLon'] * (nLon - 1)
    meta['north'] = meta['south'] + meta['spacingLat'] * (nLat - 1)

    # Read all time steps: interleaved [speed, direction] per step
    times = []
    all_speed = np.zeros((nTimes, nLat, nLon), dtype=np.float32)
    all_dir = np.zeros((nTimes, nLat, nLon), dtype=np.float32)

    for t in range(nTimes):
        gname = f'SurfaceCurrent/SurfaceCurrent.01/Group_{t+1:03d}'
        if gname not in f:
            break
        g = f[gname]
        times.append(str(g.attrs.get('timePoint', '')))
        vals = g['values'][:]
        speed = vals['surfaceCurrentSpeed'].astype(np.float32)
        direction = vals['surfaceCurrentDirection'].astype(np.float32)
        speed[speed < -9990] = NO_DATA
        direction[direction < -9990] = NO_DATA
        all_speed[t] = speed
        all_dir[t] = direction

    actual_steps = len(times)

    # Binary: speed frames then direction frames (Float32)
    with open(output_path + '.bin', 'wb') as fout:
        fout.write(all_speed[:actual_steps].tobytes())
        fout.write(all_dir[:actual_steps].tobytes())

    valid_speed = all_speed[all_speed > NO_DATA + 1]
    metadata = {
        'format': 's111',
        'version': '1.0',
        'productSpecification': 'INT.IHO.S-111.2.0.0',
        'bounds': {'west': meta['west'], 'east': meta['east'],
                   'south': meta['south'], 'north': meta['north']},
        'grid': {'nLon': nLon, 'nLat': nLat,
                 'spacingLon': meta['spacingLon'], 'spacingLat': meta['spacingLat']},
        'time': {
            'steps': actual_steps,
            'intervalSeconds': interval,
            'first': times[0] if times else '',
            'last': times[-1] if times else '',
        },
        'speed': {
            'min': float(np.min(valid_speed)) if len(valid_speed) else 0,
            'max': float(np.max(valid_speed)) if len(valid_speed) else 0,
        },
        'dataLayout': 'speed_frames_then_direction_frames',
        'noDataValue': NO_DATA,
        'dataType': 'float32',
        'byteOrder': 'little-endian',
    }

    with open(output_path + '.json', 'w') as fout:
        json.dump(metadata, fout, indent=2)

    sz = os.path.getsize(output_path + '.bin')
    print(f"  -> {output_path}.bin ({sz:,} bytes, {actual_steps} steps) + .json")
    return metadata


# ========================================================================
# S-104 WATER LEVEL
# ========================================================================

def convert_s104(f, output_path):
    """Convert S-104 to PRISM time-series format."""
    grp = f['WaterLevel/WaterLevel.01']
    nLat = int(grp.attrs['numPointsLatitudinal'])
    nLon = int(grp.attrs['numPointsLongitudinal'])
    nTimes = int(grp.attrs['numberOfTimes'])
    interval = int(grp.attrs['timeRecordInterval'])

    meta = {
        'west': float(grp.attrs['gridOriginLongitude']),
        'south': float(grp.attrs['gridOriginLatitude']),
        'spacingLat': float(grp.attrs['gridSpacingLatitudinal']),
        'spacingLon': float(grp.attrs['gridSpacingLongitudinal']),
        'nLat': nLat, 'nLon': nLon,
    }
    meta['east'] = meta['west'] + meta['spacingLon'] * (nLon - 1)
    meta['north'] = meta['south'] + meta['spacingLat'] * (nLat - 1)

    times = []
    all_height = np.zeros((nTimes, nLat, nLon), dtype=np.float32)

    for t in range(nTimes):
        gname = f'WaterLevel/WaterLevel.01/Group_{t+1:03d}'
        if gname not in f:
            break
        g = f[gname]
        times.append(str(g.attrs.get('timePoint', '')))
        vals = g['values'][:]
        height = vals['waterLevelHeight'].astype(np.float32)
        height[height < -9990] = NO_DATA
        all_height[t] = height

    actual_steps = len(times)

    with open(output_path + '.bin', 'wb') as fout:
        fout.write(all_height[:actual_steps].tobytes())

    valid = all_height[all_height > NO_DATA + 1]
    metadata = {
        'format': 's104',
        'version': '1.0',
        'productSpecification': 'INT.IHO.S-104.2.0.0',
        'bounds': {'west': meta['west'], 'east': meta['east'],
                   'south': meta['south'], 'north': meta['north']},
        'grid': {'nLon': nLon, 'nLat': nLat,
                 'spacingLon': meta['spacingLon'], 'spacingLat': meta['spacingLat']},
        'time': {
            'steps': actual_steps,
            'intervalSeconds': interval,
            'first': times[0] if times else '',
            'last': times[-1] if times else '',
        },
        'height': {
            'min': float(np.min(valid)) if len(valid) else 0,
            'max': float(np.max(valid)) if len(valid) else 0,
        },
        'noDataValue': NO_DATA,
        'dataType': 'float32',
        'byteOrder': 'little-endian',
    }

    with open(output_path + '.json', 'w') as fout:
        json.dump(metadata, fout, indent=2)

    sz = os.path.getsize(output_path + '.bin')
    print(f"  -> {output_path}.bin ({sz:,} bytes, {actual_steps} steps) + .json")
    return metadata


# ========================================================================
# MAIN: AUTO-DETECT AND CONVERT
# ========================================================================

def main(input_dir, output_dir=None):
    if output_dir is None:
        output_dir = os.path.join(os.path.dirname(input_dir.rstrip('/\\')), 'converted')
    os.makedirs(output_dir, exist_ok=True)

    # Find all HDF5 files
    h5_files = []
    for root, dirs, files in os.walk(input_dir):
        for fname in files:
            if fname.upper().endswith('.H5'):
                h5_files.append(os.path.join(root, fname))

    if not h5_files:
        print(f"No .H5 files found in {input_dir}")
        return

    print(f"Found {len(h5_files)} HDF5 file(s)\n")

    # Group by format
    by_format = {'s102': [], 's111': [], 's104': [], 'unknown': []}
    for path in sorted(h5_files):
        try:
            f = h5py.File(path, 'r')
            fmt = detect_format(f)
            name = os.path.basename(path)
            if fmt:
                by_format[fmt].append((path, f, name))
            else:
                by_format['unknown'].append((path, f, name))
                f.close()
        except Exception as e:
            print(f"  SKIP {os.path.basename(path)}: {e}")

    # S-102: merge all tiles into one mosaic
    if by_format['s102']:
        print(f"=== S-102 Bathymetric Surface ({len(by_format['s102'])} tiles) ===")
        tiles = []
        for path, f, name in by_format['s102']:
            depth, meta = convert_s102_tile(f)
            valid = np.sum(~np.isnan(depth))
            print(f"  {name}: {meta['nLon']}x{meta['nLat']}, {valid:,} valid")
            tiles.append((depth, meta))
            f.close()
        write_s102(tiles, os.path.join(output_dir, 's102_bathy'))

    # S-111: convert each file separately (different time ranges / areas)
    if by_format['s111']:
        print(f"\n=== S-111 Surface Currents ({len(by_format['s111'])} files) ===")
        for path, f, name in by_format['s111']:
            stem = os.path.splitext(name)[0]
            print(f"  {name}:")
            convert_s111(f, os.path.join(output_dir, f's111_{stem}'))
            f.close()

    # S-104: convert each file separately
    if by_format['s104']:
        print(f"\n=== S-104 Water Level ({len(by_format['s104'])} files) ===")
        for path, f, name in by_format['s104']:
            stem = os.path.splitext(name)[0]
            print(f"  {name}:")
            convert_s104(f, os.path.join(output_dir, f's104_{stem}'))
            f.close()

    if by_format['unknown']:
        print(f"\n=== Skipped ({len(by_format['unknown'])} unknown format) ===")
        for path, f, name in by_format['unknown']:
            print(f"  {name}")

    print(f"\nDone. Output in: {output_dir}")


if __name__ == '__main__':
    if len(sys.argv) < 2:
        print(__doc__)
        sys.exit(1)

    input_dir = sys.argv[1]
    output_dir = None
    for i, arg in enumerate(sys.argv):
        if arg == '--output-dir' and i + 1 < len(sys.argv):
            output_dir = sys.argv[i + 1]

    main(input_dir, output_dir)
