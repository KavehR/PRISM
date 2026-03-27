#!/usr/bin/env python3
"""
s102_convert.py — Convert S-102 Bathymetric Surface HDF5 tiles to PRISM binary format.

Reads all S-102 .H5 tiles from a CATALOG.XML or directory, merges them into
a single mosaic grid, and outputs:
  - {name}.bin  — Float32 depth values (row-major, south→north, west→east)
  - {name}.json — Metadata (bounds, dimensions, resolution, stats)

The output format is consumed by PRISM's S102Loader.js.

Usage:
    python s102_convert.py <S102_DIR> [--output <name>]

Example:
    python s102_convert.py data/IHO/JDD_test_arcgis/S102/S100_ROOT/S-102/DATASET_FILES
"""

import h5py
import numpy as np
import struct
import json
import os
import sys
import glob


FILL_VALUE = 1_000_000.0  # S-102 no-data sentinel
NAN_FILL = -9999.0        # Output no-data value


def read_s102_tile(path):
    """Read a single S-102 HDF5 tile. Returns (depth_array, metadata_dict)."""
    f = h5py.File(path, 'r')
    grp = f['BathymetryCoverage/BathymetryCoverage.01']
    vals = f['BathymetryCoverage/BathymetryCoverage.01/Group_001/values']

    depth = vals['depth'][:].astype(np.float32)
    depth[depth >= FILL_VALUE] = np.nan

    meta = {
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

    f.close()
    return depth, meta


def merge_tiles(tiles):
    """Merge multiple S-102 tiles into a single mosaic grid."""
    # Compute the combined bounding box
    west = min(t[1]['west'] for t in tiles)
    east = max(t[1]['east'] for t in tiles)
    south = min(t[1]['south'] for t in tiles)
    north = max(t[1]['north'] for t in tiles)

    # Use the finest resolution from all tiles
    spacingLat = min(t[1]['spacingLat'] for t in tiles)
    spacingLon = min(t[1]['spacingLon'] for t in tiles)

    # Compute output dimensions
    nLon = round((east - west) / spacingLon)
    nLat = round((north - south) / spacingLat)

    print(f"  Mosaic: {nLon} x {nLat} ({nLon * nLat:,} pixels)")
    print(f"  Bounds: lon [{west:.4f}, {east:.4f}] lat [{south:.4f}, {north:.4f}]")
    print(f"  Resolution: {spacingLon:.6f}° x {spacingLat:.6f}°")

    # Allocate output grid (NaN = no data)
    mosaic = np.full((nLat, nLon), np.nan, dtype=np.float32)

    # Place each tile into the mosaic
    for depth, meta in tiles:
        # Compute pixel offset of this tile in the mosaic
        col_start = round((meta['originLon'] - west) / spacingLon)
        row_start = round((meta['originLat'] - south) / spacingLat)

        # Tile dimensions
        th, tw = depth.shape

        # Clip to mosaic bounds
        r0 = max(0, row_start)
        r1 = min(nLat, row_start + th)
        c0 = max(0, col_start)
        c1 = min(nLon, col_start + tw)

        tr0 = r0 - row_start
        tr1 = tr0 + (r1 - r0)
        tc0 = c0 - col_start
        tc1 = tc0 + (c1 - c0)

        # Copy valid data (don't overwrite existing valid data with NaN)
        tile_slice = depth[tr0:tr1, tc0:tc1]
        valid = ~np.isnan(tile_slice)
        mosaic[r0:r1, c0:c1][valid] = tile_slice[valid]

    return mosaic, {
        'west': west,
        'east': east,
        'south': south,
        'north': north,
        'spacingLat': spacingLat,
        'spacingLon': spacingLon,
        'nLat': nLat,
        'nLon': nLon,
    }


def convert(input_dir, output_name='s102_bathy'):
    """Convert all S-102 tiles in a directory to PRISM binary format."""
    # Find all .H5 files
    h5_files = []
    for root, dirs, files in os.walk(input_dir):
        for f in files:
            if f.upper().endswith('.H5'):
                h5_files.append(os.path.join(root, f))

    if not h5_files:
        print(f"No .H5 files found in {input_dir}")
        return

    print(f"Found {len(h5_files)} S-102 tile(s)")

    # Read all tiles
    tiles = []
    for path in sorted(h5_files):
        name = os.path.basename(path)
        try:
            depth, meta = read_s102_tile(path)
            valid = np.sum(~np.isnan(depth))
            print(f"  {name}: {meta['nLon']}x{meta['nLat']}, {valid:,} valid px")
            tiles.append((depth, meta))
        except Exception as e:
            print(f"  {name}: SKIPPED ({e})")

    if not tiles:
        print("No valid tiles found")
        return

    # Merge into mosaic
    print("\nMerging tiles...")
    mosaic, meta = merge_tiles(tiles)

    # Compute stats on valid data
    valid_data = mosaic[~np.isnan(mosaic)]
    stats = {
        'min': float(np.min(valid_data)) if len(valid_data) > 0 else 0,
        'max': float(np.max(valid_data)) if len(valid_data) > 0 else 0,
        'mean': float(np.mean(valid_data)) if len(valid_data) > 0 else 0,
        'validPixels': int(len(valid_data)),
        'totalPixels': int(mosaic.size),
        'coverage': float(len(valid_data) / mosaic.size),
    }
    print(f"  Depth range: [{stats['min']:.2f}, {stats['max']:.2f}]m")
    print(f"  Coverage: {stats['coverage']*100:.1f}%")

    # Replace NaN with fill value for binary output
    output = mosaic.copy()
    output[np.isnan(output)] = NAN_FILL

    # Write binary (Float32, row-major, south→north, west→east)
    output_dir = os.path.dirname(os.path.abspath(output_name))
    bin_path = output_name + '.bin'
    json_path = output_name + '.json'

    with open(bin_path, 'wb') as f:
        f.write(output.tobytes())
    print(f"\nWrote {bin_path} ({os.path.getsize(bin_path):,} bytes)")

    # Write metadata JSON
    metadata = {
        'format': 's102',
        'version': '1.0',
        'productSpecification': 'INT.IHO.S-102.3.0.0',
        'bounds': {
            'west': meta['west'],
            'east': meta['east'],
            'south': meta['south'],
            'north': meta['north'],
        },
        'grid': {
            'nLon': meta['nLon'],
            'nLat': meta['nLat'],
            'spacingLon': meta['spacingLon'],
            'spacingLat': meta['spacingLat'],
        },
        'depth': stats,
        'noDataValue': NAN_FILL,
        'dataType': 'float32',
        'byteOrder': 'little-endian',
    }

    with open(json_path, 'w') as f:
        json.dump(metadata, f, indent=2)
    print(f"Wrote {json_path}")

    return metadata


if __name__ == '__main__':
    if len(sys.argv) < 2:
        print(__doc__)
        sys.exit(1)

    input_dir = sys.argv[1]
    output_name = 'data/s102_bathy'

    for i, arg in enumerate(sys.argv):
        if arg == '--output' and i + 1 < len(sys.argv):
            output_name = sys.argv[i + 1]

    convert(input_dir, output_name)
