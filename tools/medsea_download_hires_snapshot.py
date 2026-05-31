#!/usr/bin/env python3
"""
medsea_download_hires_snapshot.py — Download a SINGLE daily frame of MEDSEA
currents at native ~4.2 km resolution (stride 1) for particle visualization.

Picks February 15, 2025 — peak Liguro-Provençal / Northern Current strength,
best chance to resolve the Ligurian figure-8 recirculation.

Output: data/MEDSEA/converted_daily_cur_hires/
    medsea_currents.bin   ~40 MB (1 frame × 12 depths × native grid)
    medsea_currents.json  metadata

Usage:
    python tools/medsea_download_hires_snapshot.py [output_dir]
"""

import sys
import os
import json
import time as _time
from pathlib import Path

import numpy as np

try:
    import copernicusmarine as cm
except ImportError:
    print("ERROR: pip install copernicusmarine", flush=True)
    sys.exit(1)

STRIDE = 1           # native resolution (~4.2 km)
NODATA = -9999.0
DATASET_ID = "cmems_mod_med_phy-cur_my_4.2km_P1D-m"

LON_MIN, LON_MAX = -6.0, 36.3
LAT_MIN, LAT_MAX = 30.2, 46.0

# Single snapshot date
SNAPSHOT_DATE = "2025-02-15"

# 12 log-spaced target depths (same as the time-series downloader)
TARGET_DEPTHS = [1, 5, 10, 25, 50, 100, 250, 500, 1000, 2000, 3500, 5000]


def select_nearest_depths(available, targets):
    available = np.asarray(available, dtype=np.float64)
    indices = set()
    for t in targets:
        idx = int(np.abs(available - t).argmin())
        indices.add(idx)
    indices = sorted(indices)
    return indices, available[indices].tolist()


def main():
    out_dir = Path(sys.argv[1]) if len(sys.argv) > 1 else Path("data/MEDSEA/converted_daily_cur_hires")
    out_dir.mkdir(parents=True, exist_ok=True)

    print(f"CMEMS dataset: {DATASET_ID}", flush=True)
    print(f"Output: {out_dir}", flush=True)
    print(f"Snapshot: {SNAPSHOT_DATE} (stride {STRIDE} = native resolution)", flush=True)
    print(flush=True)

    t_start = _time.time()
    print("Fetching from CMEMS ...", flush=True)

    ds = cm.open_dataset(
        dataset_id=DATASET_ID,
        variables=["uo", "vo"],
        minimum_longitude=LON_MIN,
        maximum_longitude=LON_MAX,
        minimum_latitude=LAT_MIN,
        maximum_latitude=LAT_MAX,
        start_datetime=f"{SNAPSHOT_DATE}T00:00:00",
        end_datetime=f"{SNAPSHOT_DATE}T23:59:59",
    )

    lon_name = 'longitude' if 'longitude' in ds.coords else 'lon'
    lat_name = 'latitude' if 'latitude' in ds.coords else 'lat'
    depth_name = 'depth' if 'depth' in ds.coords else 'lev'

    lon_full = ds[lon_name].values
    lat_full = ds[lat_name].values
    all_depths = ds[depth_name].values

    lon_sub = lon_full[::STRIDE]
    lat_sub = lat_full[::STRIDE]
    nlon = len(lon_sub)
    nlat = len(lat_sub)

    depth_indices, actual_depths = select_nearest_depths(all_depths, TARGET_DEPTHS)
    nDepth = len(actual_depths)

    print(f"Grid: {len(lon_full)}x{len(lat_full)} native -> {nlon}x{nlat} (stride {STRIDE})", flush=True)
    print(f"Depths: {nDepth} levels: {[round(d, 1) for d in actual_depths]}", flush=True)

    # Fetch data
    print("Loading u/v arrays ...", flush=True)
    u_sel = ds['uo'].isel({depth_name: depth_indices}).values   # (1, nDepth, lat, lon)
    v_sel = ds['vo'].isel({depth_name: depth_indices}).values

    u_sub = u_sel[:, :, ::STRIDE, ::STRIDE]   # (1, nDepth, nlat, nlon)
    v_sub = v_sel[:, :, ::STRIDE, ::STRIDE]

    print(f"Data shape: {u_sub.shape}", flush=True)

    # Speed + direction
    speed_3d = np.sqrt(u_sub**2 + v_sub**2).astype(np.float32)
    dir_3d = ((90.0 - np.degrees(np.arctan2(v_sub, u_sub))) % 360.0).astype(np.float32)

    nan_mask = ~np.isfinite(speed_3d)
    speed_3d[nan_mask] = NODATA
    dir_3d[nan_mask] = NODATA

    # Surface slab
    surf_speed = speed_3d[:, 0, :, :]
    surf_dir = dir_3d[:, 0, :, :]

    # Speed stats
    valid = speed_3d[speed_3d != NODATA]
    speed_min = float(valid.min()) if valid.size > 0 else 0.0
    speed_max = float(valid.max()) if valid.size > 0 else 2.0
    speed_p95 = float(np.percentile(valid, 95)) if valid.size > 0 else speed_max

    # Write binary
    bin_path = out_dir / 'medsea_currents.bin'
    print("Writing binary ...", flush=True)
    with open(bin_path, 'wb') as f:
        f.write(surf_speed.tobytes())
        f.write(surf_dir.tobytes())
        f.write(speed_3d.tobytes())
        f.write(dir_3d.tobytes())

    bin_size = os.path.getsize(bin_path)

    lon_min, lon_max = float(lon_sub[0]), float(lon_sub[-1])
    lat_min, lat_max = float(lat_sub[0]), float(lat_sub[-1])

    meta = {
        'grid': {'nLon': nlon, 'nLat': nlat, 'nDepth': nDepth},
        'time': {
            'steps': 1,
            'first': SNAPSHOT_DATE.replace('-', '') + 'T000000Z',
            'last': SNAPSHOT_DATE.replace('-', '') + 'T000000Z',
            'intervalSeconds': 86400,
        },
        'bounds': {'west': lon_min, 'east': lon_max, 'south': lat_min, 'north': lat_max},
        'speed': {
            'min': round(speed_min, 6),
            'max': round(speed_max, 6),
            'p95': round(speed_p95, 4),
        },
        'depths': [round(d, 2) for d in actual_depths],
        'noDataValue': NODATA,
        'layout': 'volume',
        'product': 'MEDSEA_MULTIYEAR_PHY_006_004',
        'subProduct': DATASET_ID,
        'nativeGrid': {'lon': len(lon_full), 'lat': len(lat_full)},
    }

    meta_path = out_dir / 'medsea_currents.json'
    with open(meta_path, 'w') as f:
        json.dump(meta, f, indent=2)

    ds.close()

    elapsed = _time.time() - t_start
    print(f"\nDone in {elapsed:.0f}s", flush=True)
    print(f"  Binary: {bin_path} ({bin_size / 1024 / 1024:.1f} MB)", flush=True)
    print(f"  Grid: {nlon} x {nlat} x {nDepth} depths", flush=True)
    print(f"  Speed: [{speed_min:.4f}, {speed_max:.4f}] m/s  P95={speed_p95:.4f}", flush=True)


if __name__ == '__main__':
    main()
