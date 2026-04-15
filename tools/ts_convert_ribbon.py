#!/usr/bin/env python3
"""
ts_convert_ribbon.py -- Generate a dense coastal "Projections" ribbon of
virtual temperature stations encircling the Mediterranean and Black Sea.

Samples CMEMS monthly reanalysis at regular intervals along a pre-defined
coastline path. Each virtual station is stored in the same .bin + .json
format as existing TS stations so the ribbon drops into TSRenderer with
zero code changes.

Goal: showcase PRISM's capacity for large multi-disciplinary datasets
via a seamless animated thermal ring around both basins.

Output per station:
  <output_dir>/<ribbon_key>_wc.json
  <output_dir>/<ribbon_key>_<YYYY>.bin

Usage:
  python ts_convert_ribbon.py [output_dir] [--start YYYY] [--end YYYY]
  Default: output_dir = data/TS/converted/ , years = 2018..2023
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
    print('ERROR: copernicusmarine is not installed.')
    sys.exit(1)


# ---------------------------------------------------------------------------
# CMEMS products (monthly — 30x less bandwidth than daily, still smooth anim)
# ---------------------------------------------------------------------------
PRODUCTS = {
    'med': {
        'dataset_id': 'cmems_mod_med_phy-temp_my_4.2km_P1M-m',
        'product_id': 'MEDSEA_MULTIYEAR_PHY_006_004',
        'resolution_km': 4.2,
        'basin_label': 'Mediterranean',
    },
    'blk': {
        'dataset_id': 'cmems_mod_blk_phy-temp_my_2.5km_P1M-m',
        'product_id': 'BLKSEA_MULTIYEAR_PHY_007_004',
        'resolution_km': 2.5,
        'basin_label': 'Black Sea',
    },
}

TARGET_DEPTHS = [5, 10, 15, 20, 25, 30, 35, 40]
BBOX_HALF = 0.15  # slightly larger for sparse coastal cells
NEARBY_LAND_TOLERANCE = 0.25  # degrees — scan bigger bbox for Adriatic / Aegean

# ---------------------------------------------------------------------------
# Coastal waypoints — hand-picked to trace the Med + Black Sea coastlines
# clockwise. Spacing ~1-2° (100-200 km) so the ribbon looks continuous.
# Each point = (lon, lat, label, country, basin)
# ---------------------------------------------------------------------------
WAYPOINTS = [
    # ─── Western Mediterranean (Iberian Peninsula, south France, W Italy) ────
    ('gibraltar',       -5.40, 36.10, 'Gibraltar Strait',      'Spain',    'med'),
    ('malaga',          -4.40, 36.60, 'Malaga Coast',          'Spain',    'med'),
    ('almeria',         -2.40, 36.70, 'Almeria',               'Spain',    'med'),
    ('cartagena',       -0.90, 37.55, 'Cartagena',             'Spain',    'med'),
    ('alicante',         0.10, 38.25, 'Alicante',              'Spain',    'med'),
    ('valencia',         0.10, 39.40, 'Valencia',              'Spain',    'med'),
    ('barcelona',        2.40, 41.25, 'Barcelona',             'Spain',    'med'),
    ('roussillon',       3.40, 42.60, 'Roussillon Coast',      'France',   'med'),
    ('montpellier',      3.90, 43.30, 'Montpellier',           'France',   'med'),
    ('toulon',           6.00, 43.05, 'Toulon',                'France',   'med'),
    ('nice',             7.40, 43.55, 'Nice / Cote d\'Azur',   'France',   'med'),
    ('genova',           8.90, 44.20, 'Genoa',                 'Italy',    'med'),
    ('livorno',         10.10, 43.55, 'Livorno',               'Italy',    'med'),
    ('civitavecchia',   11.70, 42.00, 'Civitavecchia',         'Italy',    'med'),
    ('naples',          14.10, 40.70, 'Naples',                'Italy',    'med'),
    # ─── Sicily + Ionian (south Italy, Malta, Greece west) ──────────────────
    ('calabria',        15.80, 38.40, 'Calabria',              'Italy',    'med'),
    ('palermo',         13.30, 38.30, 'Palermo',               'Italy',    'med'),
    ('messina',         15.50, 37.80, 'Messina Strait',        'Italy',    'med'),
    ('syracuse',        15.30, 36.90, 'Syracuse',              'Italy',    'med'),
    ('malta_south',     14.50, 35.80, 'Malta South',           'Malta',    'med'),
    ('otranto',         18.50, 40.10, 'Otranto Strait',        'Italy',    'med'),
    ('corfu',           19.90, 39.60, 'Corfu',                 'Greece',   'med'),
    ('patras',          21.60, 38.30, 'Patras',                'Greece',   'med'),
    ('kalamata',        22.20, 36.90, 'Kalamata',              'Greece',   'med'),
    ('kithira',         23.30, 36.10, 'Kithira Island',        'Greece',   'med'),
    # ─── Aegean Sea (Greece east, Turkey west) ───────────────────────────────
    ('crete_chania',    24.00, 35.40, 'Chania, Crete',         'Greece',   'med'),
    ('crete_heraklion', 25.30, 35.20, 'Heraklion, Crete',      'Greece',   'med'),
    ('santorini',       25.40, 36.30, 'Santorini',             'Greece',   'med'),
    ('mykonos',         25.50, 37.30, 'Mykonos',               'Greece',   'med'),
    ('lesvos',          25.90, 38.90, 'Lesvos',                'Greece',   'med'),
    ('limnos',          25.20, 39.90, 'Limnos',                'Greece',   'med'),
    ('dardanelles',     26.30, 40.20, 'Dardanelles Approach',  'Turkey',   'med'),
    ('izmir',           26.60, 38.40, 'Izmir Bay',             'Turkey',   'med'),
    ('marmaris',        28.10, 36.70, 'Marmaris',              'Turkey',   'med'),
    ('antalya',         30.80, 36.50, 'Antalya',               'Turkey',   'med'),
    # ─── Levantine Basin (Cyprus, Lebanon, Israel, Egypt, Libya) ─────────────
    ('cyprus_south',    33.10, 34.40, 'Cyprus South',          'Cyprus',   'med'),
    ('cyprus_east',     34.30, 35.00, 'Cyprus East',           'Cyprus',   'med'),
    ('beirut',          35.30, 33.90, 'Beirut Coast',          'Lebanon',  'med'),
    ('haifa',           34.90, 32.80, 'Haifa',                 'Israel',   'med'),
    ('tel_aviv',        34.60, 32.00, 'Tel Aviv',              'Israel',   'med'),
    ('gaza',            34.10, 31.50, 'Gaza Coast',            'Palestine','med'),
    ('port_said',       32.40, 31.40, 'Port Said',             'Egypt',    'med'),
    ('damietta',        31.70, 31.70, 'Damietta',              'Egypt',    'med'),
    ('alex_west',       29.10, 31.40, 'Alexandria West',       'Egypt',    'med'),
    ('marsa_matruh',    27.30, 31.60, 'Marsa Matruh',          'Egypt',    'med'),
    ('tobruk',          23.90, 32.50, 'Tobruk',                'Libya',    'med'),
    ('benghazi',        20.00, 32.40, 'Benghazi',              'Libya',    'med'),
    ('sirte',           16.60, 32.00, 'Gulf of Sirte',         'Libya',    'med'),
    ('tripoli',         13.20, 33.00, 'Tripoli',               'Libya',    'med'),
    ('gabes',           10.60, 34.20, 'Gulf of Gabes',         'Tunisia',  'med'),
    ('sfax',            11.00, 34.70, 'Sfax',                  'Tunisia',  'med'),
    ('tunis',           10.40, 36.80, 'Tunis Gulf',            'Tunisia',  'med'),
    ('bizerte',          9.80, 37.40, 'Bizerte',               'Tunisia',  'med'),
    # ─── Algeria and Morocco (N Africa back to Gibraltar) ────────────────────
    ('annaba',           7.90, 37.00, 'Annaba',                'Algeria',  'med'),
    ('algiers',          3.20, 37.10, 'Algiers',               'Algeria',  'med'),
    ('oran',            -0.50, 36.00, 'Oran',                  'Algeria',  'med'),
    ('al_hoceima',      -3.80, 35.40, 'Al Hoceima',            'Morocco',  'med'),
    # ─── Adriatic (clockwise N from Otranto) ─────────────────────────────────
    ('bari',            17.10, 41.00, 'Bari',                  'Italy',    'med'),
    ('ancona',          13.60, 43.70, 'Ancona',                'Italy',    'med'),
    ('venice',          12.70, 45.30, 'Venice Gulf',           'Italy',    'med'),
    ('split',           16.40, 43.40, 'Split',                 'Croatia',  'med'),
    ('dubrovnik',       18.20, 42.65, 'Dubrovnik',             'Croatia',  'med'),
    ('durres',          19.40, 41.30, 'Durres',                'Albania',  'med'),
    # ─── Black Sea (clockwise from Bosphorus) ─────────────────────────────────
    ('bosphorus',       29.20, 41.20, 'Bosphorus Exit',        'Turkey',   'blk'),
    ('zonguldak',       31.80, 41.50, 'Zonguldak',             'Turkey',   'blk'),
    ('samsun',          36.30, 41.30, 'Samsun',                'Turkey',   'blk'),
    ('trabzon',         39.70, 41.00, 'Trabzon',               'Turkey',   'blk'),
    ('batumi',          41.60, 41.70, 'Batumi',                'Georgia',  'blk'),
    ('sukhumi',         40.90, 42.90, 'Sukhumi',               'Georgia',  'blk'),
    ('sochi',           39.70, 43.50, 'Sochi',                 'Russia',   'blk'),
    ('novorossiysk',    37.80, 44.70, 'Novorossiysk',          'Russia',   'blk'),
    ('kerch',           36.50, 45.30, 'Kerch Strait',          'Russia',   'blk'),
    ('yalta',           34.20, 44.50, 'Yalta',                 'Ukraine',  'blk'),
    ('sevastopol',      33.40, 44.50, 'Sevastopol',            'Ukraine',  'blk'),
    ('odessa',          30.80, 46.30, 'Odessa',                'Ukraine',  'blk'),
    ('danube_delta',    29.80, 45.10, 'Danube Delta',          'Romania',  'blk'),
    ('mangalia',        28.60, 43.80, 'Mangalia',              'Romania',  'blk'),
    ('varna',           28.20, 43.20, 'Varna',                 'Bulgaria', 'blk'),
    ('sozopol',         27.80, 42.40, 'Sozopol',               'Bulgaria', 'blk'),
    ('igneada',         28.10, 41.80, 'Igneada',               'Turkey',   'blk'),
]


def data_source_note(basin):
    p = PRODUCTS[basin]
    return (
        f'Projection ribbon sampled from CMEMS {p["product_id"]} '
        f'({p["resolution_km"]} km monthly reanalysis) at this coastal '
        f'waypoint -- synthetic interpolation station for PRISM demo.'
    )


def pick_nearest_valid_cell(surface_slice, target_lat, target_lon, lats, lons):
    best = None
    for i, la in enumerate(lats):
        for j, lo in enumerate(lons):
            v = surface_slice[i, j]
            if not np.isfinite(v):
                continue
            d2 = (la - target_lat) ** 2 + (lo - target_lon) ** 2
            if best is None or d2 < best[0]:
                best = (d2, i, j, la, lo)
    return best


def interp_profile(raw_profile, raw_depths, target_depths):
    valid = np.isfinite(raw_profile)
    if not valid.any():
        return np.full(len(target_depths), np.nan, dtype=np.float32)
    rd = raw_depths[valid]
    rv = raw_profile[valid]
    out = np.interp(target_depths, rd, rv,
                    left=rv[0] if target_depths[0] >= rd[0] - 0.5 else np.nan,
                    right=rv[-1] if target_depths[-1] <= rd[-1] + 5.0 else np.nan)
    return out.astype(np.float32)


def fetch_year_profiles(waypoint, year):
    key, lon, lat, label, country, basin = waypoint
    product = PRODUCTS[basin]
    dataset_id = product['dataset_id']

    # Try expanding bbox if first attempt finds no valid cell
    for half in (BBOX_HALF, NEARBY_LAND_TOLERANCE, NEARBY_LAND_TOLERANCE * 2):
        try:
            ds = copernicusmarine.open_dataset(
                dataset_id=dataset_id,
                minimum_longitude=lon - half,
                maximum_longitude=lon + half,
                minimum_latitude=lat - half,
                maximum_latitude=lat + half,
                minimum_depth=0.0,
                maximum_depth=45.0,
                start_datetime=f'{year}-01-01',
                end_datetime=f'{year}-12-31',
                variables=['thetao'],
            )
        except Exception as exc:
            return None, None, None, None, f'open_dataset failed: {exc}'

        lats = ds.latitude.values
        lons = ds.longitude.values
        depths = ds.depth.values
        times = ds.time.values

        surface0 = ds.thetao.isel(time=0, depth=0).values
        result = pick_nearest_valid_cell(surface0, lat, lon, lats, lons)
        if result is not None:
            break
    else:
        return None, None, None, None, 'no valid cell in any bbox'

    i, j = result[1], result[2]
    cell_lat, cell_lon = float(result[3]), float(result[4])

    profile_series = ds.thetao.isel(latitude=i, longitude=j).values
    interp = np.empty((profile_series.shape[0], len(TARGET_DEPTHS)), dtype=np.float32)
    for t_idx in range(profile_series.shape[0]):
        interp[t_idx] = interp_profile(profile_series[t_idx], depths, TARGET_DEPTHS)

    ts = [datetime.fromtimestamp(
              t.astype('datetime64[s]').astype('int64'), tz=timezone.utc)
          for t in times]

    return ts, interp, cell_lat, cell_lon, None


def process_waypoint(waypoint, years, output_dir):
    key, lon, lat, label, country, basin = waypoint
    all_vals = []
    year_blocks = []
    cell_latlon = None

    for year in years:
        ts, matrix, cell_lat, cell_lon, err = fetch_year_profiles(waypoint, year)
        if err:
            print(f'  [{key}] {year}: SKIP ({err})', flush=True)
            continue
        if cell_latlon is None:
            cell_latlon = (cell_lat, cell_lon)
        finite = matrix[np.isfinite(matrix)]
        if finite.size == 0:
            continue
        all_vals.append(finite)
        year_blocks.append((year, ts, matrix))
        print(f'  [{key}] {year}: {len(ts)} frames, cell=({cell_lat:.3f},{cell_lon:.3f})',
              flush=True)

    if not year_blocks:
        print(f'  [{key}] FAILED — no valid data')
        return None

    concat = np.concatenate(all_vals)
    tmin, tmax = float(concat.min()), float(concat.max())
    margin = (tmax - tmin) * 0.02
    norm_min = float(tmin - margin)
    norm_max = float(tmax + margin)
    norm_range = float(norm_max - norm_min)

    periods_meta = []
    total_frames = 0

    for year, ts, matrix in year_blocks:
        frame_count, num_depths = matrix.shape
        buf = bytearray(frame_count * num_depths * 4)
        valid = nan = 0
        for ii in range(frame_count):
            for jj in range(num_depths):
                raw = matrix[ii, jj]
                if math.isfinite(raw):
                    norm = max(0.0, min(1.0, (raw - norm_min) / norm_range))
                    valid += 1
                else:
                    norm = float('nan')
                    nan += 1
                struct.pack_into('<f', buf, (ii * num_depths + jj) * 4, norm)

        bin_name = f'{key}_{year}.bin'
        with open(os.path.join(output_dir, bin_name), 'wb') as fp:
            fp.write(buf)

        first_dt, last_dt = ts[0], ts[-1]
        periods_meta.append({
            'periodCode': str(year),
            'label': f'{year} (CMEMS)',
            'binFile': bin_name,
            'frameCount': frame_count,
            'firstTimestamp': first_dt.strftime('%Y-%m-%dT%H:%M:%SZ'),
            'lastTimestamp': last_dt.strftime('%Y-%m-%dT%H:%M:%SZ'),
            'firstEpoch': first_dt.timestamp(),
            'lastEpoch': last_dt.timestamp(),
            'byteLength': len(buf),
            'validValues': valid,
            'nanValues': nan,
        })
        total_frames += frame_count

    cell_lat, cell_lon = cell_latlon
    meta = {
        'station': {
            'name': f'{label} (projection)',
            'location': f'{label}, coastal waypoint',
            'lat': lat,
            'lon': lon,
            'modelGridLat': round(cell_lat, 4),
            'modelGridLon': round(cell_lon, 4),
            'seafloorDepth': 42.0,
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
        'group': 'CIESM Tropical Signals',
        'subgroup': 'Projections',
        'country': country,
        'basin': PRODUCTS[basin]['basin_label'],
        'dataSource': data_source_note(basin),
        'dataSourceId': PRODUCTS[basin]['dataset_id'],
        'dataSourceProduct': PRODUCTS[basin]['product_id'],
        'demoPlaceholder': True,
        'ribbonStation': True,
    }

    json_path = os.path.join(output_dir, f'{key}_wc.json')
    with open(json_path, 'w') as fp:
        json.dump(meta, fp, indent=2)
    print(f'  [{key}] OK — {len(periods_meta)} periods, {total_frames} frames, '
          f'{tmin:.1f}..{tmax:.1f}C', flush=True)
    return meta


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('output_dir', nargs='?',
                        default=os.path.join('data', 'TS', 'converted'))
    parser.add_argument('--start', type=int, default=2018)
    parser.add_argument('--end', type=int, default=2023)
    parser.add_argument('--only', action='append', default=None)
    args = parser.parse_args()

    os.makedirs(args.output_dir, exist_ok=True)
    years = list(range(args.start, args.end + 1))
    waypoints = WAYPOINTS
    if args.only:
        waypoints = [w for w in WAYPOINTS if w[0] in args.only]

    print('Ribbon waypoint converter')
    print(f'  output_dir : {args.output_dir}')
    print(f'  years      : {years[0]}..{years[-1]}')
    print(f'  waypoints  : {len(waypoints)}')
    print(f'  datasets   : med={PRODUCTS["med"]["dataset_id"]}')
    print(f'             : blk={PRODUCTS["blk"]["dataset_id"]}')
    print('')

    ok = fail = 0
    for w in waypoints:
        result = process_waypoint(w, years, args.output_dir)
        if result:
            ok += 1
        else:
            fail += 1

    print(f'\n{"="*60}\nRibbon complete: {ok} OK / {fail} failed '
          f'out of {len(waypoints)} waypoints.')


if __name__ == '__main__':
    main()
