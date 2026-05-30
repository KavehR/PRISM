#!/usr/bin/env python3
"""
medsea_interpolate_depths.py — Add linearly interpolated intermediate depth
levels to the MEDSEA currents binary, filling large gaps below ~250m.

Reads the existing medsea_currents.bin + .json, inserts synthetic depth
levels by lerping (u, v) components between bracketing real levels, and
writes an updated binary + JSON. No CMEMS re-download needed.

The interpolation converts (speed, direction) → (u, v), lerps in Cartesian
space (correct for vector quantities), then converts back. noData cells
propagate — if either bracket is noData, the interpolated cell is noData.

Usage:
    python tools/medsea_interpolate_depths.py
"""

import sys
import json
import os
import numpy as np
from pathlib import Path

NODATA = -9999.0

# Intermediate depths to insert (metres). Each must fall between two
# existing depth levels. The script finds the bracketing pair and lerps.
INSERT_DEPTHS = [
    170.0,    # between 97.9 and 249.9 (gap 152m → 72+80)
    370.0,    # between 249.9 and 492.7 (gap 243m → 120+123)
    750.0,    # between 492.7 and 1005.1 (gap 513m → 257+255)
    1300.0,   # between 1005.1 and 2001.4 (gap 996m → 295+701)
    1650.0,   # between 1005.1 and 2001.4 (fills the 701m remainder → 350+351)
    2400.0,   # between 2001.4 and 3459.4 (gap 1458m → 399+1059)
    2900.0,   # between 2001.4 and 3459.4 (fills → 499+559)
    4000.0,   # between 3459.4 and 5020.1 (gap 1561m → 541+1020)
    4500.0,   # between 3459.4 and 5020.1 (fills → 501+520)
]

DEG = np.pi / 180.0


def main():
    base = Path('data/MEDSEA/converted_daily_cur')
    meta_path = base / 'medsea_currents.json'
    bin_path = base / 'medsea_currents.bin'

    # Back up originals
    bak_bin = base / 'medsea_currents_12depths.bin'
    bak_meta = base / 'medsea_currents_12depths.json'
    if not bak_bin.exists():
        print("Backing up originals...", flush=True)
        os.rename(bin_path, bak_bin)
        os.rename(meta_path, bak_meta)
        meta_path_src = bak_meta
        bin_path_src = bak_bin
    else:
        print("Backups already exist, reading from backups...", flush=True)
        meta_path_src = bak_meta
        bin_path_src = bak_bin

    meta = json.load(open(meta_path_src))
    f32 = np.fromfile(bin_path_src, dtype=np.float32)

    old_depths = np.array(meta['depths'])
    nLon = meta['grid']['nLon']
    nLat = meta['grid']['nLat']
    nDepthOld = meta['grid']['nDepth']
    steps = meta['time']['steps']
    surfSize = nLon * nLat
    surfOff = steps * surfSize

    print(f"Original: {nDepthOld} depths, {steps} frames, {nLon}x{nLat} grid", flush=True)
    print(f"Original depths: {old_depths.tolist()}", flush=True)

    # Parse binary sections
    surf_speed = f32[:surfOff].reshape(steps, nLat, nLon)
    surf_dir = f32[surfOff:2 * surfOff].reshape(steps, nLat, nLon)
    vol3Off = 2 * surfOff
    volSizeOld = nDepthOld * surfSize
    speed_3d = f32[vol3Off:vol3Off + steps * volSizeOld].reshape(steps, nDepthOld, nLat, nLon)
    dir_3d = f32[vol3Off + steps * volSizeOld:].reshape(steps, nDepthOld, nLat, nLon)

    # Build merged depth axis (sorted)
    new_depths_list = sorted(set(old_depths.tolist() + INSERT_DEPTHS))
    new_depths = np.array(new_depths_list)
    nDepthNew = len(new_depths)

    print(f"\nNew: {nDepthNew} depths", flush=True)
    print(f"New depths: {[round(d, 1) for d in new_depths_list]}", flush=True)
    print(f"Inserted: {len(INSERT_DEPTHS)} synthetic levels", flush=True)

    # Build new 3D arrays
    new_speed = np.full((steps, nDepthNew, nLat, nLon), NODATA, dtype=np.float32)
    new_dir = np.full((steps, nDepthNew, nLat, nLon), NODATA, dtype=np.float32)

    for zi_new, d in enumerate(new_depths):
        # Check if this is an existing depth
        match = np.where(np.abs(old_depths - d) < 0.01)[0]
        if len(match) > 0:
            zi_old = match[0]
            new_speed[:, zi_new] = speed_3d[:, zi_old]
            new_dir[:, zi_new] = dir_3d[:, zi_old]
            print(f"  [{zi_new:2d}] {d:8.1f}m — copied from original index {zi_old}", flush=True)
        else:
            # Find bracketing depths
            below = np.where(old_depths < d)[0]
            above = np.where(old_depths > d)[0]
            if len(below) == 0 or len(above) == 0:
                print(f"  [{zi_new:2d}] {d:8.1f}m — SKIPPED (no bracket)", flush=True)
                continue
            zi_lo = below[-1]
            zi_hi = above[0]
            d_lo = old_depths[zi_lo]
            d_hi = old_depths[zi_hi]
            t = (d - d_lo) / (d_hi - d_lo)

            # Convert to (u, v), lerp, convert back
            spd_lo = speed_3d[:, zi_lo]
            spd_hi = speed_3d[:, zi_hi]
            dir_lo = dir_3d[:, zi_lo]
            dir_hi = dir_3d[:, zi_hi]

            # noData mask: either bracket is noData → result is noData
            valid = (spd_lo != NODATA) & (spd_hi != NODATA)

            # Convert (speed, compass-dir) → (u, v)
            u_lo = spd_lo * np.sin(dir_lo * DEG)
            v_lo = spd_lo * np.cos(dir_lo * DEG)
            u_hi = spd_hi * np.sin(dir_hi * DEG)
            v_hi = spd_hi * np.cos(dir_hi * DEG)

            # Lerp
            u_new = u_lo * (1 - t) + u_hi * t
            v_new = v_lo * (1 - t) + v_hi * t

            # Convert back
            spd_new = np.sqrt(u_new**2 + v_new**2).astype(np.float32)
            dir_new = ((90.0 - np.degrees(np.arctan2(v_new, u_new))) % 360.0).astype(np.float32)

            # Apply noData mask
            spd_new[~valid] = NODATA
            dir_new[~valid] = NODATA

            new_speed[:, zi_new] = spd_new
            new_dir[:, zi_new] = dir_new

            print(f"  [{zi_new:2d}] {d:8.1f}m — interpolated (t={t:.3f}) between {d_lo:.1f}m and {d_hi:.1f}m", flush=True)

    # Write new binary
    print(f"\nWriting {bin_path} ...", flush=True)
    with open(bin_path, 'wb') as f:
        f.write(surf_speed.tobytes())
        f.write(surf_dir.tobytes())
        f.write(new_speed.tobytes())
        f.write(new_dir.tobytes())

    # Update metadata
    meta['grid']['nDepth'] = nDepthNew
    meta['depths'] = [round(d, 2) for d in new_depths_list]

    with open(meta_path, 'w') as f:
        json.dump(meta, f, indent=2)

    bin_size = os.path.getsize(bin_path)
    print(f"\nDone: {nDepthNew} depths, {bin_size / 1024 / 1024:.1f} MB", flush=True)
    print(f"Depths: {meta['depths']}", flush=True)
    print(f"Max gap: {max(new_depths[i+1]-new_depths[i] for i in range(len(new_depths)-1)):.0f}m", flush=True)


if __name__ == '__main__':
    main()
