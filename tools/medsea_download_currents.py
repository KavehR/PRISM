#!/usr/bin/env python3
"""
medsea_download_currents.py — Download + convert MEDSEA daily current velocity
in one pass using the copernicusmarine Python API. Avoids the ~600 GB raw file
by streaming data day-by-day and resampling to the target 256x96x32 grid.

Usage:
    python tools/medsea_download_currents.py [output_dir]

Default output: data/MEDSEA/converted_daily_cur/

Requires:
    pip install copernicusmarine xarray netcdf4 scipy numpy

Credentials: uses stored copernicusmarine credentials (run `copernicusmarine login` first,
or pass --username / --password).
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
    print("ERROR: pip install copernicusmarine")
    sys.exit(1)

try:
    import xarray as xr
    from scipy.interpolate import RegularGridInterpolator
except ImportError:
    print("ERROR: pip install xarray netcdf4 scipy numpy")
    sys.exit(1)

# Target grid (matches temp/salinity converters)
NX = 256
NY = 96
NZ = 32
FILL_VALUE = -999.0

DATASET_ID = "cmems_mod_med_phy-cur_my_4.2km_P1D-m"

# Geographic bounds (same as temp/salinity)
LON_MIN, LON_MAX = -6.0, 36.3
LAT_MIN, LAT_MAX = 30.2, 46.0
DEPTH_MIN, DEPTH_MAX = 0, 5500


def log_depth_levels(depth_min, depth_max, n):
    surface = max(depth_min, 0.0)
    levels = np.zeros(n, dtype=np.float64)
    levels[0] = surface
    levels[1:] = np.geomspace(max(1.0, surface + 0.5), depth_max, n - 1)
    return levels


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

    print(f"Opening CMEMS dataset: {DATASET_ID}")
    print(f"Output: {out_dir}")

    # Open dataset lazily via copernicusmarine
    kwargs = dict(
        dataset_id=DATASET_ID,
        variables=["uo", "vo"],
        minimum_longitude=LON_MIN,
        maximum_longitude=LON_MAX,
        minimum_latitude=LAT_MIN,
        maximum_latitude=LAT_MAX,
        minimum_depth=DEPTH_MIN,
        maximum_depth=DEPTH_MAX,
        start_datetime="2024-01-01T00:00:00",
        end_datetime="2025-12-31T23:59:59",
    )
    if username:
        kwargs['username'] = username
    if password:
        kwargs['password'] = password

    ds = cm.open_dataset(**kwargs)

    # Detect coordinate names
    lon_name = 'longitude' if 'longitude' in ds.coords else 'lon'
    lat_name = 'latitude' if 'latitude' in ds.coords else 'lat'
    depth_name = 'depth' if 'depth' in ds.coords else 'lev'
    time_name = 'time' if 'time' in ds.coords else 't'

    u_name = 'uo' if 'uo' in ds.data_vars else list(ds.data_vars)[0]
    v_name = 'vo' if 'vo' in ds.data_vars else list(ds.data_vars)[1]

    lon = ds[lon_name].values
    lat = ds[lat_name].values
    depth = ds[depth_name].values
    times = ds[time_name].values

    lon_min, lon_max = float(lon.min()), float(lon.max())
    lat_min, lat_max = float(lat.min()), float(lat.max())
    depth_min, depth_max = float(depth.min()), float(depth.max())

    print(f"Domain: lon [{lon_min:.2f}, {lon_max:.2f}] ({len(lon)} pts)")
    print(f"         lat [{lat_min:.2f}, {lat_max:.2f}] ({len(lat)} pts)")
    print(f"       depth [{depth_min:.1f}, {depth_max:.1f}] m ({len(depth)} levels)")
    print(f"        time: {len(times)} daily steps")
    print(f"Target grid: {NX} x {NY} x {NZ}")
    print()

    # Target coordinates
    target_lon = np.linspace(lon_min, lon_max, NX)
    target_lat = np.linspace(lat_min, lat_max, NY)
    target_depth = log_depth_levels(depth_min, depth_max, NZ)

    print(f"Depth levels (m): {', '.join(f'{d:.1f}' for d in target_depth)}")
    print()

    # Process one timestep at a time to keep memory usage low
    all_min, all_max = np.inf, -np.inf
    frames_meta = []
    year_files = {}
    bytes_per_frame = NX * NY * NZ * 4

    t_start = _time.time()
    for i, t in enumerate(times):
        t_dt = str(np.datetime_as_string(t, unit='s'))
        epoch_ms = int(
            (np.datetime64(t, 'ms') - np.datetime64('1970-01-01T00:00:00', 'ms'))
            / np.timedelta64(1, 'ms')
        )
        year = int(t_dt[:4])

        try:
            # Select single timestep (lazy)
            u_slice = ds[u_name].sel({time_name: t})
            v_slice = ds[v_name].sel({time_name: t})

            # Interpolate to target grid
            interp_coords = {
                lon_name: target_lon,
                lat_name: target_lat,
                depth_name: target_depth,
            }
            u_resampled = u_slice.interp(**interp_coords, method='linear').values.astype(np.float32)
            v_resampled = v_slice.interp(**interp_coords, method='linear').values.astype(np.float32)

            # Compute current speed
            speed = np.sqrt(u_resampled**2 + v_resampled**2)

            if speed.shape != (NZ, NY, NX):
                # Try transpose if needed
                if speed.shape == (NX, NY, NZ):
                    speed = speed.transpose(2, 1, 0)
                elif speed.shape == (NY, NX, NZ):
                    speed = speed.transpose(2, 0, 1)
                assert speed.shape == (NZ, NY, NX), f"Unexpected shape {speed.shape}"

        except Exception as e:
            print(f"  [{i+1:3d}/{len(times)}] {t_dt}  SKIPPED: {e}")
            # Write fill frame
            speed = np.full((NZ, NY, NX), FILL_VALUE, dtype=np.float32)

        # Track valid range
        valid = speed[np.isfinite(speed) & (speed != FILL_VALUE)]
        if valid.size > 0:
            vmin, vmax = float(valid.min()), float(valid.max())
            all_min = min(all_min, vmin)
            all_max = max(all_max, vmax)
        else:
            vmin = vmax = 0.0

        # Replace NaN with fill
        speed = np.nan_to_num(speed, nan=FILL_VALUE)

        # Write to per-year .bin
        bin_name = f'medsea_speed_{year}.bin'
        bin_path = out_dir / bin_name
        mode = 'ab' if bin_name in year_files else 'wb'
        with open(bin_path, mode) as f:
            f.write(speed.tobytes())

        if bin_name not in year_files:
            year_files[bin_name] = {'year': year, 'frameCount': 0, 'startIndex': i}
        year_files[bin_name]['frameCount'] += 1

        frames_meta.append({
            'index': i,
            'timeMs': epoch_ms,
            'timeISO': t_dt,
            'year': year,
            'binFile': bin_name,
            'frameInFile': year_files[bin_name]['frameCount'] - 1,
        })

        elapsed = _time.time() - t_start
        rate = (i + 1) / elapsed if elapsed > 0 else 0
        eta = (len(times) - i - 1) / rate if rate > 0 else 0
        print(
            f"  [{i+1:3d}/{len(times)}] {t_dt}  "
            f"range [{vmin:.4f}, {vmax:.4f}] m/s  "
            f"({(i+1)/len(times)*100:5.1f}%  ETA {eta:.0f}s)"
        )

    # Write metadata
    meta = {
        'variable': 'speed',
        'variableLong': 'Sea Water Current Speed',
        'units': 'm/s',
        'product': 'MEDSEA_MULTIYEAR_PHY_006_004',
        'subProduct': DATASET_ID,
        'sourceVariables': [u_name, v_name],
        'grid': {'nx': NX, 'ny': NY, 'nz': NZ},
        'geoBounds': {
            'lonMin': lon_min, 'lonMax': lon_max,
            'latMin': lat_min, 'latMax': lat_max,
            'depthMin': float(target_depth[0]),
            'depthMax': float(target_depth[-1]),
        },
        'valueRange': {
            'min': float(all_min) if np.isfinite(all_min) else 0.0,
            'max': float(all_max) if np.isfinite(all_max) else 2.0,
        },
        'fillValue': FILL_VALUE,
        'nativeGrid': {
            'lon': len(lon), 'lat': len(lat), 'depth': len(depth),
        },
        'depthLevels': [float(d) for d in target_depth],
        'bytesPerFrame': bytes_per_frame,
        'totalFrames': len(frames_meta),
        'yearFiles': [
            {
                'file': name,
                'year': info['year'],
                'frameCount': info['frameCount'],
                'startIndex': info['startIndex'],
            }
            for name, info in year_files.items()
        ],
        'frames': frames_meta,
    }

    meta_path = out_dir / 'medsea_speed.json'
    with open(meta_path, 'w') as f:
        json.dump(meta, f, indent=2)

    total_bytes = sum(os.path.getsize(out_dir / name) for name in year_files)
    elapsed = _time.time() - t_start
    print(f"\nDone in {elapsed:.0f}s: {len(frames_meta)} frames across {len(year_files)} year files")
    print(f"  Total .bin size: {total_bytes / 1024 / 1024:.1f} MB")
    print(f"  Metadata: {meta_path}")
    print(f"  Value range: [{meta['valueRange']['min']:.4f}, {meta['valueRange']['max']:.4f}] m/s")
    print(f"  Depth levels: {NZ} log-spaced, {target_depth[0]:.1f}m -> {target_depth[-1]:.1f}m")


if __name__ == '__main__':
    main()
