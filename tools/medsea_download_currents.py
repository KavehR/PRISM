#!/usr/bin/env python3
"""
medsea_download_currents.py — Download MEDSEA daily current velocity (uo + vo)
from CMEMS with multi-depth water column support.

Fetches month-by-month via the copernicusmarine Python API.
Selects log-spaced depth levels from surface to ~5000 m, subsampled with
stride 15 from the native 1016x379 grid to produce a 68x26 arrow field
at each depth level.

Output:
    data/MEDSEA/converted_daily_cur/
        medsea_currents.bin     # Binary Float32 (see layout below)
        medsea_currents.json    # S-111 style metadata with depths

Binary layout (all Float32):
    Section 1:  steps x nLat x nLon               surface speed   (m/s)
    Section 2:  steps x nLat x nLon               surface direction (compass deg)
    Section 3:  steps x nDepth x nLat x nLon      3D speed        (m/s)
    Section 4:  steps x nDepth x nLat x nLon      3D direction    (compass deg)

Usage:
    python tools/medsea_download_currents.py [output_dir]
    python tools/medsea_download_currents.py --username USER --password PASS

Requires:
    pip install copernicusmarine xarray netcdf4 numpy
"""

import sys
import os
import json
import time as _time
from pathlib import Path
from datetime import date
import calendar

import numpy as np

try:
    import copernicusmarine as cm
except ImportError:
    print("ERROR: pip install copernicusmarine", flush=True)
    sys.exit(1)

STRIDE = 15          # subsample stride from native grid
NODATA = -9999.0
DATASET_ID = "cmems_mod_med_phy-cur_my_4.2km_P1D-m"

LON_MIN, LON_MAX = -6.0, 36.3
LAT_MIN, LAT_MAX = 30.2, 46.0

START_YEAR, START_MONTH = 2024, 1
END_YEAR, END_MONTH = 2025, 12

# Log-spaced target depths in metres (surface to ~5000 m)
TARGET_DEPTHS = [1, 5, 10, 25, 50, 100, 250, 500, 1000, 2000, 3500, 5000]


def month_ranges(y0, m0, y1, m1):
    """Yield (start_date, end_date) for each month in the range."""
    y, m = y0, m0
    while (y, m) <= (y1, m1):
        d0 = date(y, m, 1)
        d1 = date(y, m, calendar.monthrange(y, m)[1])
        yield d0, d1
        m += 1
        if m > 12:
            m = 1
            y += 1


def select_nearest_depths(available, targets):
    """Return sorted unique indices into `available` nearest to each target."""
    available = np.asarray(available, dtype=np.float64)
    indices = set()
    for t in targets:
        idx = int(np.abs(available - t).argmin())
        indices.add(idx)
    indices = sorted(indices)
    return indices, available[indices].tolist()


def main():
    out_dir = Path(sys.argv[1]) if len(sys.argv) > 1 else Path("data/MEDSEA/converted_daily_cur")
    out_dir.mkdir(parents=True, exist_ok=True)

    username = None
    password = None
    for i, arg in enumerate(sys.argv):
        if arg == '--username' and i + 1 < len(sys.argv):
            username = sys.argv[i + 1]
        if arg == '--password' and i + 1 < len(sys.argv):
            password = sys.argv[i + 1]

    print(f"CMEMS dataset: {DATASET_ID}", flush=True)
    print(f"Output: {out_dir}", flush=True)
    print(f"Range: {START_YEAR}-{START_MONTH:02d} to {END_YEAR}-{END_MONTH:02d}", flush=True)
    print(f"Target depths: {TARGET_DEPTHS}", flush=True)
    print(flush=True)

    months = list(month_ranges(START_YEAR, START_MONTH, END_YEAR, END_MONTH))
    print(f"{len(months)} months to process", flush=True)

    # Accumulate frames across all months
    all_surf_speed = []
    all_surf_dir = []
    all_3d_speed = []
    all_3d_dir = []
    all_times = []
    nlon = nlat = None
    nDepth = 0
    depth_indices = None
    actual_depths = None
    lon_min = lon_max = lat_min = lat_max = None
    speed_min, speed_max = np.inf, -np.inf

    t_start = _time.time()
    frame_count = 0

    for mi, (m_start, m_end) in enumerate(months):
        mt0 = _time.time()
        print(f"\n[{mi+1}/{len(months)}] {m_start} to {m_end} ...", flush=True)

        kwargs = dict(
            dataset_id=DATASET_ID,
            variables=["uo", "vo"],
            minimum_longitude=LON_MIN,
            maximum_longitude=LON_MAX,
            minimum_latitude=LAT_MIN,
            maximum_latitude=LAT_MAX,
            start_datetime=f"{m_start}T00:00:00",
            end_datetime=f"{m_end}T23:59:59",
        )
        if username:
            kwargs['username'] = username
        if password:
            kwargs['password'] = password

        try:
            ds = cm.open_dataset(**kwargs)
        except Exception as e:
            print(f"  OPEN FAILED: {e}", flush=True)
            continue

        # Detect coordinate names
        lon_name = 'longitude' if 'longitude' in ds.coords else 'lon'
        lat_name = 'latitude' if 'latitude' in ds.coords else 'lat'
        depth_name = 'depth' if 'depth' in ds.coords else 'lev'
        u_name = 'uo' if 'uo' in ds.data_vars else list(ds.data_vars)[0]
        v_name = 'vo' if 'vo' in ds.data_vars else list(ds.data_vars)[1]

        # On first month, discover depths and record grid info
        if nlon is None:
            lon_full = ds[lon_name].values
            lat_full = ds[lat_name].values
            lon_sub = lon_full[::STRIDE]
            lat_sub = lat_full[::STRIDE]
            nlon = len(lon_sub)
            nlat = len(lat_sub)
            lon_min, lon_max = float(lon_sub[0]), float(lon_sub[-1])
            lat_min, lat_max = float(lat_sub[0]), float(lat_sub[-1])

            all_depths = ds[depth_name].values
            depth_indices, actual_depths = select_nearest_depths(all_depths, TARGET_DEPTHS)
            nDepth = len(actual_depths)

            print(f"  Grid: {len(lon_full)}x{len(lat_full)} native -> {nlon}x{nlat} (stride {STRIDE})", flush=True)
            print(f"  Depth levels available: {len(all_depths)} ({float(all_depths[0]):.1f} to {float(all_depths[-1]):.1f} m)", flush=True)
            print(f"  Selected {nDepth} depths: {[round(d, 1) for d in actual_depths]}", flush=True)

        times = ds['time'].values
        n_days = len(times)

        try:
            # Select only our target depth indices (lazy slicing)
            u_sel = ds[u_name].isel({depth_name: depth_indices}).values   # (days, nDepth, lat, lon)
            v_sel = ds[v_name].isel({depth_name: depth_indices}).values

            # Subsample lon/lat
            u_sub = u_sel[:, :, ::STRIDE, ::STRIDE]   # (days, nDepth, nlat, nlon)
            v_sub = v_sel[:, :, ::STRIDE, ::STRIDE]

            # Speed + direction (compass degrees, CW from North)
            speed_3d = np.sqrt(u_sub**2 + v_sub**2).astype(np.float32)
            dir_3d = ((90.0 - np.degrees(np.arctan2(v_sub, u_sub))) % 360.0).astype(np.float32)

            # Replace NaN with nodata
            nan_mask = ~np.isfinite(speed_3d)
            speed_3d[nan_mask] = NODATA
            dir_3d[nan_mask] = NODATA

            # Surface slab = first depth level
            surf_speed = speed_3d[:, 0, :, :]    # (days, nlat, nlon)
            surf_dir = dir_3d[:, 0, :, :]

            # Track valid speed range
            valid = speed_3d[speed_3d != NODATA]
            if valid.size > 0:
                speed_min = min(speed_min, float(valid.min()))
                speed_max = max(speed_max, float(valid.max()))

            all_surf_speed.append(surf_speed)
            all_surf_dir.append(surf_dir)
            all_3d_speed.append(speed_3d)
            all_3d_dir.append(dir_3d)
            all_times.extend(times)
            frame_count += n_days

        except Exception as e:
            print(f"  FETCH FAILED: {e}", flush=True)
            fill_surf = np.full((n_days, nlat, nlon), NODATA, dtype=np.float32)
            fill_3d = np.full((n_days, nDepth, nlat, nlon), NODATA, dtype=np.float32)
            all_surf_speed.append(fill_surf)
            all_surf_dir.append(fill_surf.copy())
            all_3d_speed.append(fill_3d)
            all_3d_dir.append(fill_3d.copy())
            all_times.extend(times)
            frame_count += n_days

        ds.close()

        elapsed = _time.time() - t_start
        rate = frame_count / elapsed if elapsed > 0 else 0
        est_total = 731
        eta = (est_total - frame_count) / rate if rate > 0 else 0
        print(
            f"  {n_days} days fetched in {_time.time()-mt0:.1f}s  |  "
            f"total: {frame_count}/~{est_total} frames  "
            f"({frame_count/est_total*100:.0f}%)  ETA {eta:.0f}s",
            flush=True
        )

    if frame_count == 0:
        print("ERROR: no frames downloaded", flush=True)
        sys.exit(1)

    # Concatenate all months
    print(f"\nConcatenating {frame_count} frames ...", flush=True)
    surf_speed = np.concatenate(all_surf_speed, axis=0)   # (steps, nlat, nlon)
    surf_dir = np.concatenate(all_surf_dir, axis=0)
    speed_3d = np.concatenate(all_3d_speed, axis=0)       # (steps, nDepth, nlat, nlon)
    dir_3d = np.concatenate(all_3d_dir, axis=0)

    # Compute P95 for gradient normalization
    all_valid = speed_3d[speed_3d != NODATA]
    speed_p95 = float(np.percentile(all_valid, 95)) if all_valid.size > 0 else speed_max

    # Write binary: [surf speed][surf dir][3D speed][3D dir]
    bin_path = out_dir / 'medsea_currents.bin'
    print(f"Writing binary ...", flush=True)
    with open(bin_path, 'wb') as f:
        f.write(surf_speed.tobytes())
        f.write(surf_dir.tobytes())
        f.write(speed_3d.tobytes())
        f.write(dir_3d.tobytes())

    bin_size = os.path.getsize(bin_path)

    # Build time strings
    first_t = all_times[0]
    last_t = all_times[-1]
    first_str = str(np.datetime_as_string(first_t, unit='s')).replace('-', '').replace(':', '') + 'Z'
    last_str = str(np.datetime_as_string(last_t, unit='s')).replace('-', '').replace(':', '') + 'Z'

    meta = {
        'grid': {
            'nLon': nlon,
            'nLat': nlat,
            'nDepth': nDepth,
        },
        'time': {
            'steps': frame_count,
            'first': first_str,
            'last': last_str,
            'intervalSeconds': 86400,
        },
        'bounds': {
            'west': lon_min,
            'east': lon_max,
            'south': lat_min,
            'north': lat_max,
        },
        'speed': {
            'min': float(speed_min) if np.isfinite(speed_min) else 0.0,
            'max': float(speed_max) if np.isfinite(speed_max) else 2.0,
            'p95': round(speed_p95, 4),
        },
        'depths': [round(d, 2) for d in actual_depths],
        'noDataValue': NODATA,
        'layout': 'volume',
        'product': 'MEDSEA_MULTIYEAR_PHY_006_004',
        'subProduct': DATASET_ID,
        'nativeGrid': {
            'lon': int(len(lon_full)) if 'lon_full' in dir() else 1016,
            'lat': int(len(lat_full)) if 'lat_full' in dir() else 379,
        },
    }

    meta_path = out_dir / 'medsea_currents.json'
    with open(meta_path, 'w') as f:
        json.dump(meta, f, indent=2)

    elapsed = _time.time() - t_start
    surf_mb = surf_speed.nbytes * 2 / 1024 / 1024
    vol_mb = speed_3d.nbytes * 2 / 1024 / 1024
    print(f"\nDone in {elapsed:.0f}s: {frame_count} frames x {nDepth} depths", flush=True)
    print(f"  Binary: {bin_path} ({bin_size / 1024 / 1024:.1f} MB)", flush=True)
    print(f"    Surface: {surf_mb:.1f} MB, 3D volume: {vol_mb:.1f} MB", flush=True)
    print(f"  Metadata: {meta_path}", flush=True)
    print(f"  Grid: {nlon} x {nlat} x {nDepth} depths", flush=True)
    print(f"  Depths: {meta['depths']} m", flush=True)
    print(f"  Speed range: [{meta['speed']['min']:.4f}, {meta['speed']['max']:.4f}] m/s", flush=True)


if __name__ == '__main__':
    main()
