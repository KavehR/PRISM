#!/usr/bin/env python3
"""
medsea_convert_currents.py — Convert CMEMS MEDSEA daily current velocity
NetCDF (uo + vo) to PRISM-ready current speed binary tiles.

STEP 1 — Download (requires CMEMS account):

    pip install copernicusmarine

    copernicusmarine subset \
        --dataset-id cmems_mod_med_phy_my_4.2km \
        --variable uo --variable vo \
        --start-datetime "2024-01-01T00:00:00" \
        --end-datetime "2025-12-31T23:59:59" \
        --minimum-longitude -6.0 \
        --maximum-longitude 36.3 \
        --minimum-latitude 30.2 \
        --maximum-latitude 46.0 \
        --minimum-depth 0 \
        --maximum-depth 5500 \
        -o data/MEDSEA/raw/ \
        -f medsea_currents.nc

STEP 2 — Convert:

    pip install xarray netcdf4 scipy numpy

    python tools/medsea_convert_currents.py data/MEDSEA/raw/medsea_currents.nc data/MEDSEA/converted_daily_cur/

Output:
    data/MEDSEA/converted_daily_cur/
        medsea_speed.json               # metadata + frame index
        medsea_speed_2024.bin           # N frames x 256x96x32 Float32
        medsea_speed_2025.bin

Each .bin: frameCount x NZ x NY x NX x 4 bytes (Float32, depth-major order).
Speed = sqrt(uo^2 + vo^2) at each grid point.
"""

import sys
import os
import json
import time as _time
from pathlib import Path

import numpy as np

try:
    import xarray as xr
except ImportError:
    print("ERROR: pip install xarray netcdf4 scipy numpy")
    sys.exit(1)

# Target grid dimensions (match temperature/salinity converters)
NX = 256   # longitude
NY = 96    # latitude
NZ = 32    # depth

# NaN fill value
FILL_VALUE = -999.0


def log_depth_levels(depth_min, depth_max, n):
    """Log-biased depth levels: denser near surface where gradients are steepest."""
    surface = max(depth_min, 0.0)
    levels = np.zeros(n, dtype=np.float64)
    levels[0] = surface
    levels[1:] = np.geomspace(max(1.0, surface + 0.5), depth_max, n - 1)
    return levels


def detect_coord_name(ds, candidates):
    """Find the first matching coordinate name from a list of candidates."""
    for name in candidates:
        if name in ds.coords or name in ds.dims:
            return name
    return None


def main():
    if len(sys.argv) < 3:
        print(__doc__)
        print("Usage: python medsea_convert_currents.py <input.nc ...> <output_dir>")
        sys.exit(1)

    out_dir = Path(sys.argv[-1])
    nc_files = sys.argv[1:-1]
    out_dir.mkdir(parents=True, exist_ok=True)

    print(f"Opening {len(nc_files)} NetCDF file(s)...")
    ds = xr.open_mfdataset(nc_files, combine='by_coords', chunks='auto')

    # --- Detect u/v variable names ---
    U_CANDIDATES = ['uo', 'u', 'ucur', 'water_u']
    V_CANDIDATES = ['vo', 'v', 'vcur', 'water_v']

    u_name = None
    for c in U_CANDIDATES:
        if c in ds.data_vars:
            u_name = c
            break
    v_name = None
    for c in V_CANDIDATES:
        if c in ds.data_vars:
            v_name = c
            break

    if u_name is None or v_name is None:
        avail = list(ds.data_vars)
        print(f"ERROR: could not find u/v velocity variables.")
        print(f"  Available: {avail}")
        print(f"  Looked for u: {U_CANDIDATES}")
        print(f"  Looked for v: {V_CANDIDATES}")
        sys.exit(1)

    print(f"U variable: {u_name}")
    print(f"V variable: {v_name}")

    # --- Detect coordinate names ---
    lon_name = detect_coord_name(ds, ['longitude', 'lon', 'x'])
    lat_name = detect_coord_name(ds, ['latitude', 'lat', 'y'])
    depth_name = detect_coord_name(ds, ['depth', 'lev', 'level', 'z'])
    time_name = detect_coord_name(ds, ['time', 't'])

    if not all([lon_name, lat_name, depth_name, time_name]):
        print(f"ERROR: could not detect all coordinates.")
        print(f"  lon={lon_name}, lat={lat_name}, depth={depth_name}, time={time_name}")
        print(f"  Available coords: {list(ds.coords)}")
        sys.exit(1)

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

    # --- Build target coordinates ---
    target_lon = np.linspace(lon_min, lon_max, NX)
    target_lat = np.linspace(lat_min, lat_max, NY)
    target_depth = log_depth_levels(depth_min, depth_max, NZ)

    print(f"Depth levels (m): {', '.join(f'{d:.1f}' for d in target_depth)}")
    print()

    # --- Process frames, grouped by year ---
    all_min, all_max = np.inf, -np.inf
    frames_meta = []
    year_files = {}
    bytes_per_frame = NX * NY * NZ * 4

    interp_coords = {
        lon_name: target_lon,
        lat_name: target_lat,
        depth_name: target_depth,
    }

    t_start = _time.time()
    for i, t in enumerate(times):
        t_dt = str(np.datetime_as_string(t, unit='s'))
        epoch_ms = int(
            (np.datetime64(t, 'ms') - np.datetime64('1970-01-01T00:00:00', 'ms'))
            / np.timedelta64(1, 'ms')
        )
        year = int(t_dt[:4])

        # Extract single timestep for both u and v
        u_frame = ds[u_name].sel({time_name: t})
        v_frame = ds[v_name].sel({time_name: t})

        # Interpolate to target grid
        u_resampled = u_frame.interp(
            **interp_coords, method='linear'
        ).values.astype(np.float32)

        v_resampled = v_frame.interp(
            **interp_coords, method='linear'
        ).values.astype(np.float32)

        # Compute current speed = sqrt(u^2 + v^2)
        speed = np.sqrt(u_resampled**2 + v_resampled**2)

        assert speed.shape == (NZ, NY, NX), \
            f"Unexpected shape {speed.shape}, expected ({NZ}, {NY}, {NX})"

        # Track valid range before fill
        valid = speed[np.isfinite(speed)]
        if valid.size > 0:
            vmin, vmax = float(valid.min()), float(valid.max())
            all_min = min(all_min, vmin)
            all_max = max(all_max, vmax)
        else:
            vmin = vmax = 0.0

        # Replace NaN with fill value
        speed = np.nan_to_num(speed, nan=FILL_VALUE)

        # Write to per-year .bin file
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

    # --- Write metadata ---
    meta = {
        'variable': 'speed',
        'variableLong': 'Sea Water Current Speed',
        'units': 'm/s',
        'product': 'MEDSEA_MULTIYEAR_PHY_006_004',
        'subProduct': 'cmems_mod_med_phy_my_4.2km',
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

    total_bytes = sum(
        os.path.getsize(out_dir / name) for name in year_files
    )
    elapsed = _time.time() - t_start
    print(f"\nDone in {elapsed:.0f}s: {len(frames_meta)} frames across {len(year_files)} year files")
    print(f"  Total .bin size: {total_bytes / 1024 / 1024:.1f} MB")
    print(f"  Metadata: {meta_path}")
    print(f"  Value range: [{meta['valueRange']['min']:.4f}, {meta['valueRange']['max']:.4f}] m/s")
    print(f"  Depth levels: {NZ} log-spaced, {target_depth[0]:.1f}m -> {target_depth[-1]:.1f}m")


if __name__ == '__main__':
    main()
