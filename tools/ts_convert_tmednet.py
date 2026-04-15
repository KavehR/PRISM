#!/usr/bin/env python3
"""
ts_convert_tmednet.py -- Build T-MEDNET virtual-station water column dataset
from CMEMS MEDSEA reanalysis (MEDSEA_MULTIYEAR_PHY_006_004).

Produces .bin + .json files compatible with PRISM's TSLoader/TSRenderer, one
station per T-MEDNET flagship site, one period per year. Intended as a
disclosed-placeholder demonstration while awaiting real T-MEDNET HOBO
in-situ feeds -- output JSON carries dataSource='CMEMS reanalysis (demo)'.

Data source:
  Dataset : cmems_mod_med_phy-temp_my_4.2km_P1D-m  (daily potential temperature)
  Grid    : 4.2 km horizontal, 14 vertical levels to 42 m, 1987-present
  License : CMEMS open licence -- attribution required

Output per station:
  <output_dir>/<station_key>_wc.json
  <output_dir>/<station_key>_<YYYY>.bin    (one file per year)

Usage:
  python ts_convert_tmednet.py [output_dir] [--start YYYY] [--end YYYY]
  Default: output_dir = data/TS/converted/ , years = 2018..2024
"""
from __future__ import annotations

import argparse
import json
import math
import os
import struct
import sys
from datetime import datetime, timezone

import numpy as np

try:
    import copernicusmarine
except ImportError:
    print('ERROR: copernicusmarine is not installed. Run: pip install copernicusmarine')
    sys.exit(1)


# ---------------------------------------------------------------------------
# Virtual-station catalogue (well-documented T-MEDNET flagship sites)
# ---------------------------------------------------------------------------
# CMEMS products per basin
PRODUCTS = {
    'med': {
        'dataset_id': 'cmems_mod_med_phy-temp_my_4.2km_P1D-m',
        'product_id': 'MEDSEA_MULTIYEAR_PHY_006_004',
        'resolution_km': 4.2,
        'basin_label': 'Mediterranean',
    },
    'blk': {
        'dataset_id': 'cmems_mod_blk_phy-temp_my_2.5km_P1D-m',
        'product_id': 'BLKSEA_MULTIYEAR_PHY_007_004',
        'resolution_km': 2.5,
        'basin_label': 'Black Sea',
    },
}

STATIONS = [
    # Mediterranean — T-MEDNET flagship sites
    {
        'key': 'medes', 'basin': 'med',
        'name': 'Medes Islands Water Column',
        'location': 'Medes Islands Marine Reserve, Catalonia, Spain',
        'lat': 42.045, 'lon': 3.230, 'country': 'Spain',
    },
    {
        'key': 'scandola', 'basin': 'med',
        'name': 'Scandola Water Column',
        'location': 'Scandola Nature Reserve, Corsica, France',
        'lat': 42.370, 'lon': 8.550, 'country': 'France',
    },
    {
        'key': 'mljet', 'basin': 'med',
        'name': 'Mljet Island Water Column',
        'location': 'Mljet National Park, Croatia (Adriatic)',
        'lat': 42.760, 'lon': 17.380, 'country': 'Croatia',
    },
    # Additional Mediterranean — broader basin coverage
    {
        'key': 'columbretes', 'basin': 'med',
        'name': 'Columbretes Islands Water Column',
        'location': 'Columbretes Marine Reserve, Balearic Sea, Spain',
        'lat': 39.890, 'lon': 0.680, 'country': 'Spain',
    },
    {
        'key': 'marseille', 'basin': 'med',
        'name': 'Marseille (Riou) Water Column',
        'location': 'Riou Archipelago, Calanques NP, France',
        'lat': 43.170, 'lon': 5.390, 'country': 'France',
    },
    {
        'key': 'zakynthos', 'basin': 'med',
        'name': 'Zakynthos Water Column',
        'location': 'Zakynthos NMP, Ionian Sea, Greece',
        'lat': 37.710, 'lon': 20.830, 'country': 'Greece',
    },
    {
        'key': 'alexandria', 'basin': 'med',
        'name': 'Alexandria Water Column',
        'location': 'Alexandria coastal waters, Egypt',
        'lat': 31.250, 'lon': 29.900, 'country': 'Egypt',
    },
    # Black Sea
    {
        'key': 'constanta', 'basin': 'blk',
        'name': 'Constanta Water Column',
        'location': 'Constanta shelf, Romanian Black Sea',
        'lat': 44.150, 'lon': 28.750, 'country': 'Romania',
    },
    {
        'key': 'burgas', 'basin': 'blk',
        'name': 'Burgas Water Column',
        'location': 'Burgas Bay, Bulgarian Black Sea',
        'lat': 42.450, 'lon': 27.600, 'country': 'Bulgaria',
    },
    {
        'key': 'sinop', 'basin': 'blk',
        'name': 'Sinop Water Column',
        'location': 'Sinop Peninsula, Turkish Black Sea',
        'lat': 42.080, 'lon': 35.200, 'country': 'Turkey',
    },
]

TARGET_DEPTHS = [5, 10, 15, 20, 25, 30, 35, 40]  # T-MEDNET standard levels
BBOX_HALF = 0.10  # +/- degrees around station for nearest-valid-cell lookup


def data_source_note(basin_key):
    p = PRODUCTS[basin_key]
    return (
        f'CMEMS {p["product_id"]} reanalysis ({p["resolution_km"]} km) -- demo '
        f'placeholder at T-MEDNET-style site coordinates while awaiting '
        f'in-situ HOBO feeds.'
    )


def pick_nearest_valid_cell(surface_slice, target_lat, target_lon,
                            lats, lons):
    """Scan the surface grid for the valid (non-NaN) cell nearest to the target."""
    best = None  # (dist2, i, j)
    for i, la in enumerate(lats):
        for j, lo in enumerate(lons):
            v = surface_slice[i, j]
            if not np.isfinite(v):
                continue
            d2 = (la - target_lat) ** 2 + (lo - target_lon) ** 2
            if best is None or d2 < best[0]:
                best = (d2, i, j, la, lo)
    if best is None:
        raise RuntimeError('No valid offshore grid cell inside bbox')
    return best[1], best[2], best[3], best[4]


def interp_profile(raw_profile, raw_depths, target_depths):
    """Linear interpolation of a 1-D thetao profile onto TARGET_DEPTHS."""
    valid = np.isfinite(raw_profile)
    if not valid.any():
        return np.full(len(target_depths), np.nan, dtype=np.float32)
    rd = raw_depths[valid]
    rv = raw_profile[valid]
    out = np.interp(target_depths, rd, rv,
                    left=np.nan if target_depths[0] < rd[0] - 0.5 else rv[0],
                    right=np.nan if target_depths[-1] > rd[-1] + 5.0 else rv[-1])
    return out.astype(np.float32)


def fetch_year_profiles(station, year):
    """Fetch daily depth profiles for one year from CMEMS. Returns (timestamps, matrix)."""
    lat, lon = station['lat'], station['lon']
    basin = station.get('basin', 'med')
    product = PRODUCTS[basin]
    dataset_id = product['dataset_id']
    print(f'  [{station["key"]}/{basin}] {year}: fetching {dataset_id} ...',
          flush=True)

    ds = copernicusmarine.open_dataset(
        dataset_id=dataset_id,
        minimum_longitude=lon - BBOX_HALF,
        maximum_longitude=lon + BBOX_HALF,
        minimum_latitude=lat - BBOX_HALF,
        maximum_latitude=lat + BBOX_HALF,
        minimum_depth=0.0,
        maximum_depth=45.0,
        start_datetime=f'{year}-01-01',
        end_datetime=f'{year}-12-31',
        variables=['thetao'],
    )

    lats = ds.latitude.values
    lons = ds.longitude.values
    depths = ds.depth.values
    times = ds.time.values

    # Pick nearest offshore grid cell using the first time step's surface field
    surface0 = ds.thetao.isel(time=0, depth=0).values
    i, j, cell_lat, cell_lon = pick_nearest_valid_cell(
        surface0, lat, lon, lats, lons)

    # Full (time, depth) slice at selected cell
    profile_series = ds.thetao.isel(latitude=i, longitude=j).values  # (time, depth)

    # Interpolate each time step onto TARGET_DEPTHS
    interp = np.empty((profile_series.shape[0], len(TARGET_DEPTHS)),
                      dtype=np.float32)
    for t_idx in range(profile_series.shape[0]):
        interp[t_idx] = interp_profile(
            profile_series[t_idx], depths, TARGET_DEPTHS)

    # Convert numpy datetime64 -> python datetime
    ts = [datetime.fromtimestamp(
              t.astype('datetime64[s]').astype('int64'),
              tz=timezone.utc)
          for t in times]

    print(f'    cell=({cell_lat:.4f}N, {cell_lon:.4f}E) '
          f'frames={len(ts)} depths={len(TARGET_DEPTHS)}',
          flush=True)
    return ts, interp, cell_lat, cell_lon


def write_period_bin(path, interp_matrix, norm_min, norm_range):
    """Normalise thetao values to [0,1] and pack as little-endian float32."""
    frame_count, num_depths = interp_matrix.shape
    buf = bytearray(frame_count * num_depths * 4)
    valid = 0
    nan = 0
    for i in range(frame_count):
        for j in range(num_depths):
            raw = interp_matrix[i, j]
            if math.isfinite(raw):
                norm = max(0.0, min(1.0, (raw - norm_min) / norm_range))
                valid += 1
            else:
                norm = float('nan')
                nan += 1
            struct.pack_into('<f', buf, (i * num_depths + j) * 4, norm)
    with open(path, 'wb') as fp:
        fp.write(buf)
    return len(buf), valid, nan


def process_station(station, years, output_dir):
    print(f'\n{"="*70}\nStation: {station["key"]}  ({station["location"]})\n'
          f'{"="*70}', flush=True)

    year_blocks = []
    all_vals = []
    cell_latlon = None

    for year in years:
        try:
            ts, matrix, cell_lat, cell_lon = fetch_year_profiles(station, year)
        except Exception as exc:  # noqa: BLE001
            print(f'  WARN: {year} fetch failed -> {exc!r}')
            continue
        if cell_latlon is None:
            cell_latlon = (cell_lat, cell_lon)
        finite = matrix[np.isfinite(matrix)]
        if finite.size == 0:
            print(f'  WARN: {year} has no finite values, skipping')
            continue
        all_vals.append(finite)
        year_blocks.append((year, ts, matrix))

    if not year_blocks:
        print('  ERROR: no data fetched for station')
        return None

    concat = np.concatenate(all_vals)
    tmin = float(concat.min())
    tmax = float(concat.max())
    margin = (tmax - tmin) * 0.02
    norm_min = float(tmin - margin)
    norm_max = float(tmax + margin)
    norm_range = float(norm_max - norm_min)

    station_key = station['key']
    periods_meta = []
    total_frames = 0

    for year, ts, matrix in year_blocks:
        bin_name = f'{station_key}_{year}.bin'
        bin_path = os.path.join(output_dir, bin_name)
        byte_len, valid, nan = write_period_bin(
            bin_path, matrix, norm_min, norm_range)

        first_dt, last_dt = ts[0], ts[-1]
        periods_meta.append({
            'periodCode': str(year),
            'label': f'{year} (CMEMS)',
            'binFile': bin_name,
            'frameCount': len(ts),
            'firstTimestamp': first_dt.strftime('%Y-%m-%dT%H:%M:%SZ'),
            'lastTimestamp': last_dt.strftime('%Y-%m-%dT%H:%M:%SZ'),
            'firstEpoch': first_dt.timestamp(),
            'lastEpoch': last_dt.timestamp(),
            'byteLength': byte_len,
            'validValues': valid,
            'nanValues': nan,
        })
        total_frames += len(ts)
        print(f'  wrote {bin_name}: {len(ts)} frames, '
              f'{valid} valid / {nan} NaN ({byte_len // 1024} KB)')

    seafloor = float(max(TARGET_DEPTHS) + 2.0)
    cell_lat, cell_lon = cell_latlon if cell_latlon else (station['lat'], station['lon'])
    cell_lat = float(cell_lat)
    cell_lon = float(cell_lon)

    meta = {
        'station': {
            'name': station['name'],
            'location': station['location'],
            'lat': station['lat'],
            'lon': station['lon'],
            'modelGridLat': round(cell_lat, 4),
            'modelGridLon': round(cell_lon, 4),
            'seafloorDepth': seafloor,
        },
        'depths': TARGET_DEPTHS,
        'numDepths': len(TARGET_DEPTHS),
        'totalFrames': total_frames,
        'periodCount': len(periods_meta),
        'periods': periods_meta,
        'temperature': {
            'min': round(tmin, 3),
            'max': round(tmax, 3),
            'unit': '\u00b0C',
            'normMin': round(norm_min, 3),
            'normMax': round(norm_max, 3),
        },
        'binary': {
            'format': 'float32',
            'layout': 'frameCount \u00d7 numDepths per period',
        },
        'group': 'T-MEDNET',
        'country': station['country'],
        'dataSource': data_source_note(station.get('basin', 'med')),
        'dataSourceId': PRODUCTS[station.get('basin', 'med')]['dataset_id'],
        'dataSourceProduct': PRODUCTS[station.get('basin', 'med')]['product_id'],
        'basin': PRODUCTS[station.get('basin', 'med')]['basin_label'],
        'demoPlaceholder': True,
    }

    json_path = os.path.join(output_dir, f'{station_key}_wc.json')
    with open(json_path, 'w') as fp:
        json.dump(meta, fp, indent=2)
    print(f'  [OK] {json_path}')
    print(f'  total: {len(periods_meta)} periods, {total_frames} frames, '
          f'range {tmin:.2f}-{tmax:.2f} C')
    return meta


def main():
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument('output_dir', nargs='?',
                        default=os.path.join('data', 'TS', 'converted'))
    parser.add_argument('--start', type=int, default=2018)
    parser.add_argument('--end', type=int, default=2024)
    parser.add_argument('--only', action='append', default=None,
                        help='Station key(s) to process (repeatable)')
    args = parser.parse_args()

    os.makedirs(args.output_dir, exist_ok=True)
    years = list(range(args.start, args.end + 1))
    stations = [s for s in STATIONS
                if args.only is None or s['key'] in args.only]

    print(f'T-MEDNET virtual-station converter')
    print(f'  output_dir : {args.output_dir}')
    print(f'  years      : {years[0]}..{years[-1]}')
    print(f'  stations   : {[s["key"] for s in stations]}')
    basins_used = sorted({s.get('basin', 'med') for s in stations})
    for b in basins_used:
        print(f'  dataset[{b}] : {PRODUCTS[b]["dataset_id"]}')

    for station in stations:
        process_station(station, years, args.output_dir)

    print('\nAll stations processed.')


if __name__ == '__main__':
    main()
