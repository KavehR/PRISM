#!/usr/bin/env python3
"""
medsea_download_currents.py — Download MEDSEA daily surface current velocity
(uo + vo) from CMEMS and convert to PRISM S-111 arrow format.

Fetches month-by-month (bulk per month) via the copernicusmarine Python API.
Surface-only (~1 m depth) subsampled with stride 15 from the native 1016x379
grid to produce a 68x26 arrow field.

Output:
    data/MEDSEA/converted_daily_cur/
        medsea_currents.bin     # [speed frames][direction frames], Float32
        medsea_currents.json    # S-111 style metadata

Binary layout (all Float32):
    offset 0:                     steps x nLat x nLon  speed   (m/s)
    offset steps*nLat*nLon*4:     steps x nLat x nLon  direction (compass deg)

Usage:
    python tools/medsea_download_currents.py [output_dir]

Requires:
    pip install copernicusmarine xarray netcdf4 numpy
"""

import sys
import os
import json
import time as _time
from pathlib import Path
from datetime import date, timedelta
import calendar

import numpy as np

try:
    import copernicusmarine as cm
except ImportError:
    print("ERROR: pip install copernicusmarine", flush=True)
    sys.exit(1)

try:
    import xarray as xr
except ImportError:
    print("ERROR: pip install xarray netcdf4 numpy", flush=True)
    sys.exit(1)

STRIDE = 15          # subsample stride from native grid
NODATA = -9999.0
DATASET_ID = "cmems_mod_med_phy-cur_my_4.2km_P1D-m"

LON_MIN, LON_MAX = -6.0, 36.3
LAT_MIN, LAT_MAX = 30.2, 46.0

START_YEAR, START_MONTH = 2024, 1
END_YEAR, END_MONTH = 2025, 12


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
    print(flush=True)

    months = list(month_ranges(START_YEAR, START_MONTH, END_YEAR, END_MONTH))
    print(f"{len(months)} months to process", flush=True)

    # Accumulate frames across all months
    all_speed = []
    all_direction = []
    all_times = []
    nlon = nlat = None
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
            minimum_depth=0,
            maximum_depth=2,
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

        # On first month, record grid info
        if nlon is None:
            lon_full = ds[lon_name].values
            lat_full = ds[lat_name].values
            lon_sub = lon_full[::STRIDE]
            lat_sub = lat_full[::STRIDE]
            nlon = len(lon_sub)
            nlat = len(lat_sub)
            lon_min, lon_max = float(lon_sub[0]), float(lon_sub[-1])
            lat_min, lat_max = float(lat_sub[0]), float(lat_sub[-1])
            print(f"  Grid: {len(lon_full)}x{len(lat_full)} native -> {nlon}x{nlat} (stride {STRIDE})", flush=True)

        times = ds['time'].values
        n_days = len(times)

        try:
            # Bulk fetch whole month — surface only
            u_all = ds[u_name].squeeze(depth_name, drop=True).values  # (days, lat, lon)
            v_all = ds[v_name].squeeze(depth_name, drop=True).values

            # Subsample
            u_sub = u_all[:, ::STRIDE, ::STRIDE]
            v_sub = v_all[:, ::STRIDE, ::STRIDE]

            # Speed + direction
            speed = np.sqrt(u_sub**2 + v_sub**2).astype(np.float32)
            direction = ((90.0 - np.degrees(np.arctan2(v_sub, u_sub))) % 360.0).astype(np.float32)

            # Replace NaN with nodata
            nan_mask = ~np.isfinite(speed)
            speed[nan_mask] = NODATA
            direction[nan_mask] = NODATA

            # Track valid range
            valid = speed[speed != NODATA]
            if valid.size > 0:
                speed_min = min(speed_min, float(valid.min()))
                speed_max = max(speed_max, float(valid.max()))

            all_speed.append(speed)
            all_direction.append(direction)
            all_times.extend(times)
            frame_count += n_days

        except Exception as e:
            print(f"  FETCH FAILED: {e}", flush=True)
            # Fill with nodata
            fill = np.full((n_days, nlat, nlon), NODATA, dtype=np.float32)
            all_speed.append(fill)
            all_direction.append(fill.copy())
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

    # Concatenate all months
    print(f"\nConcatenating {frame_count} frames ...", flush=True)
    speed_all = np.concatenate(all_speed, axis=0)    # (frames, nlat, nlon)
    dir_all = np.concatenate(all_direction, axis=0)

    # Write binary: [all speed] [all direction]
    bin_path = out_dir / 'medsea_currents.bin'
    with open(bin_path, 'wb') as f:
        f.write(speed_all.tobytes())
        f.write(dir_all.tobytes())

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
            'nDepth': 1,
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
        },
        'noDataValue': NODATA,
        'layout': 'surface',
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
    print(f"\nDone in {elapsed:.0f}s: {frame_count} frames", flush=True)
    print(f"  Binary: {bin_path} ({bin_size / 1024 / 1024:.1f} MB)", flush=True)
    print(f"  Metadata: {meta_path}", flush=True)
    print(f"  Grid: {nlon} x {nlat}", flush=True)
    print(f"  Speed range: [{meta['speed']['min']:.4f}, {meta['speed']['max']:.4f}] m/s", flush=True)


if __name__ == '__main__':
    main()
