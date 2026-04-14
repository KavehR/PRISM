#!/usr/bin/env python3
"""
ts_convert_turkey.py -- Convert Turkey Tropical Signals HOBO CSV data to .bin + .json

Reads French-format HOBO logger CSV exports from 5 Turkish stations across
multiple deployment folders. Each folder becomes a period.

Format: Title line, French headers, MM/DD/YY HH:MM:SS AM/PM dates, GMT+03:00

Output per station:
  <output_dir>/<station>_wc.json
  <output_dir>/<station>_<period>.bin

Usage:
  python ts_convert_turkey.py [input_dir] [output_dir]
  Default: data/TS/Turkey/NEW logger files - Turkey -> data/TS/converted/
"""

import os
import sys
import struct
import json
import math
import re
from datetime import datetime, timedelta

# -- Station metadata (approximate offshore coordinates) ----------------
STATIONS = {
    'Ayvalik': {
        'name': 'Ayvalik Water Column',
        'location': 'Ayvalik, Balikesir, Turkey',
        'lat': 39.32,
        'lon': 26.69,
        'prefix_patterns': ['TR_Ayv', 'TR_AYVALIK', 'TR_AYVALK'],
    },
    'Bodrum': {
        'name': 'Bodrum Orak Water Column',
        'location': 'Orak Island, Bodrum, Turkey',
        'lat': 36.97,
        'lon': 27.59,
        'prefix_patterns': ['tur_bod_orak'],
    },
    'Gokceada': {
        'name': 'Gokceada Water Column',
        'location': 'Gokceada (Yelken), Turkey',
        'lat': 40.20,
        'lon': 25.91,
        'prefix_patterns': ['tur_gada_yelka', 'tur_gokceada_yelken'],
    },
    'Keldag': {
        'name': 'Keldag Water Column',
        'location': 'Keldag, Iskenderun Bay, Turkey',
        'lat': 36.58,
        'lon': 36.18,
        'prefix_patterns': ['tur_iskbay_keldag'],
    },
    'Saros': {
        'name': 'Saros Gulf Water Column',
        'location': 'Saros Gulf, Turkey',
        'lat': 40.55,
        'lon': 26.46,
        'prefix_patterns': ['TR_Saros'],
    },
}

TZ_OFFSET = 3  # GMT+03:00 for all Turkey loggers


def identify_station(filename):
    """Match filename to station by prefix pattern."""
    for station, meta in STATIONS.items():
        for pat in meta['prefix_patterns']:
            if filename.startswith(pat):
                return station
    return None


def parse_depth_from_filename(filename):
    """Extract depth from filename like 'TR_Ayv_202108_10m.csv' -> 10."""
    # Remove _0 suffix (duplicate indicator)
    base = filename.replace('.csv', '').rstrip('_0')
    m = re.search(r'_(\d+)m$', base)
    return int(m.group(1)) if m else None


def parse_hobo_date(date_str):
    """Parse HOBO date: 'MM/DD/YY HH:MM:SS AM/PM' -> datetime (UTC)."""
    date_str = date_str.strip().strip('"')
    for fmt in [
        '%m/%d/%y %I:%M:%S %p',    # 08/23/21 04:00:00 PM
        '%m/%d/%Y %I:%M:%S %p',    # 08/23/2021 04:00:00 PM
        '%m/%d/%y %H:%M:%S',       # fallback 24h
        '%m/%d/%Y %H:%M:%S',
        '%Y-%m-%d %H:%M:%S',       # ISO
    ]:
        try:
            dt = datetime.strptime(date_str, fmt)
            return dt - timedelta(hours=TZ_OFFSET)  # convert to UTC
        except ValueError:
            pass
    return None


def read_hobo_csv(filepath):
    """Read French HOBO CSV. Returns dict {datetime_str: temperature}."""
    data = {}
    bad = 0
    with open(filepath, 'r', encoding='utf-8-sig') as f:
        lines = f.readlines()

    # Skip title line (line 0) and header line (line 1), data starts at line 2
    for line in lines[2:]:
        line = line.strip()
        if not line:
            continue
        # Split by comma but respect quotes
        parts = line.split(',')
        if len(parts) < 3:
            bad += 1
            continue

        # Column 1: date, Column 2: temperature
        date_str = parts[1].strip().strip('"')
        dt = parse_hobo_date(date_str)
        if dt is None:
            bad += 1
            continue

        temp_str = parts[2].strip().strip('"')
        try:
            temp = float(temp_str)
            if temp < 5 or temp > 40:
                temp = float('nan')  # filter anomalies
        except ValueError:
            temp = float('nan')

        # Use ISO key for alignment across files
        key = dt.strftime('%Y-%m-%d %H:%M:%S')
        data[key] = temp

    return data, bad


def format_period_label(first_dt, last_dt):
    months = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec']
    return f"{months[first_dt.month-1]} {first_dt.year} - {months[last_dt.month-1]} {last_dt.year}"


def process_station(station_name, station_meta, period_folders, output_dir, global_depths):
    """Process all periods for one station."""
    print(f'\n{"="*60}')
    print(f'Station: {station_name} ({len(period_folders)} periods, depths={global_depths})')
    print(f'{"="*60}')

    num_depths = len(global_depths)
    depth_to_idx = {d: i for i, d in enumerate(global_depths)}

    # Collect temperature range across all periods
    all_temps = []
    period_data = []  # [(folder_name, {depth: {ts_key: temp}}, sorted_keys)]

    for folder_name, files in sorted(period_folders, key=lambda x: x[0]):
        print(f'\n  Period: {folder_name}')
        depth_series = {}

        for depth, fpath in files:
            print(f'    {os.path.basename(fpath)} ({depth}m)...', end='')
            data, bad = read_hobo_csv(fpath)
            print(f' {len(data)} records' + (f', {bad} bad' if bad else ''))
            depth_series[depth] = data
            all_temps.extend(t for t in data.values() if math.isfinite(t))

        # Union of timestamps for this period
        all_ts = set()
        for d_data in depth_series.values():
            all_ts.update(d_data.keys())
        sorted_ts = sorted(all_ts)
        period_data.append((folder_name, depth_series, sorted_ts))

    if not all_temps:
        print('  ERROR: No valid temperatures!')
        return

    global_tmin = min(all_temps)
    global_tmax = max(all_temps)
    print(f'\n  Temperature range: {global_tmin:.3f} - {global_tmax:.3f} C')

    margin = (global_tmax - global_tmin) * 0.02
    norm_min = global_tmin - margin
    norm_max = global_tmax + margin
    norm_range = norm_max - norm_min

    # Write per-period binary files
    station_key = station_name.lower()
    periods_meta = []
    total_frames = 0

    for folder_name, depth_series, sorted_ts in period_data:
        if not sorted_ts:
            continue

        frame_count = len(sorted_ts)
        first_dt = datetime.strptime(sorted_ts[0], '%Y-%m-%d %H:%M:%S')
        last_dt = datetime.strptime(sorted_ts[-1], '%Y-%m-%d %H:%M:%S')
        period_code = f'{first_dt.year}{first_dt.month:02d}-{last_dt.year}{last_dt.month:02d}'

        bin_name = f'{station_key}_{period_code}.bin'
        bin_path = os.path.join(output_dir, bin_name)
        bin_data = bytearray(frame_count * num_depths * 4)

        valid_count = 0
        nan_count = 0

        for i, ts_key in enumerate(sorted_ts):
            for j, depth in enumerate(global_depths):
                raw = depth_series.get(depth, {}).get(ts_key, float('nan'))
                if math.isfinite(raw):
                    norm = max(0.0, min(1.0, (raw - norm_min) / norm_range))
                    valid_count += 1
                else:
                    norm = float('nan')
                    nan_count += 1
                struct.pack_into('<f', bin_data, (i * num_depths + j) * 4, norm)

        with open(bin_path, 'wb') as f:
            f.write(bin_data)

        period_label = format_period_label(first_dt, last_dt)
        first_epoch = first_dt.timestamp()
        last_epoch = last_dt.timestamp()

        periods_meta.append({
            'periodCode': period_code,
            'label': period_label,
            'binFile': bin_name,
            'frameCount': frame_count,
            'firstTimestamp': first_dt.isoformat() + 'Z',
            'lastTimestamp': last_dt.isoformat() + 'Z',
            'firstEpoch': first_epoch,
            'lastEpoch': last_epoch,
            'byteLength': len(bin_data),
            'validValues': valid_count,
            'nanValues': nan_count,
        })
        total_frames += frame_count
        print(f'  {bin_name}: {frame_count} frames, {period_label}, '
              f'{valid_count} valid / {nan_count} NaN ({len(bin_data)//1024} KB)')

    # Compute seafloor depth
    seafloor = max(global_depths) + 1.0

    # Write JSON
    meta = {
        'station': {
            'name': station_meta['name'],
            'location': station_meta['location'],
            'lat': station_meta['lat'],
            'lon': station_meta['lon'],
            'seafloorDepth': seafloor,
        },
        'depths': global_depths,
        'numDepths': num_depths,
        'totalFrames': total_frames,
        'periodCount': len(periods_meta),
        'periods': periods_meta,
        'temperature': {
            'min': round(global_tmin, 3),
            'max': round(global_tmax, 3),
            'unit': '\u00b0C',
            'normMin': round(norm_min, 3),
            'normMax': round(norm_max, 3),
        },
        'binary': {
            'format': 'float32',
            'layout': 'frameCount \u00d7 numDepths per period',
        },
        'group': 'CIESM Tropical Signals',
        'country': 'Turkey',
    }

    json_path = os.path.join(output_dir, f'{station_key}_wc.json')
    with open(json_path, 'w') as fp:
        json.dump(meta, fp, indent=2)

    print(f'\n  [OK] {json_path}')
    print(f'  Total: {len(periods_meta)} periods, {total_frames} frames, {num_depths} depths')


def main():
    input_dir = sys.argv[1] if len(sys.argv) > 1 else os.path.join('data', 'TS', 'Turkey', 'NEW logger files - Turkey')
    output_dir = sys.argv[2] if len(sys.argv) > 2 else os.path.join('data', 'TS', 'converted')
    os.makedirs(output_dir, exist_ok=True)

    # Scan all subfolders for CSV files, group by station then folder
    # station_folders = { station_name: [(folder_name, [(depth, filepath), ...]), ...] }
    station_folders = {}
    # Also track global depths per station
    station_depths = {}

    for folder_name in sorted(os.listdir(input_dir)):
        folder_path = os.path.join(input_dir, folder_name)
        if not os.path.isdir(folder_path) or folder_name == 'Photos':
            continue

        csvs = sorted([f for f in os.listdir(folder_path) if f.endswith('.csv')])
        for csv_name in csvs:
            station = identify_station(csv_name)
            if station is None:
                print(f'WARNING: Cannot identify station for {csv_name} in {folder_name} -- skipping')
                continue

            depth = parse_depth_from_filename(csv_name)
            if depth is None:
                print(f'WARNING: Cannot parse depth from {csv_name} -- skipping')
                continue

            # Check for duplicate (_0 suffix) -- skip if non-_0 version exists
            if csv_name.replace('.csv', '').endswith('_0'):
                base_name = csv_name.replace('_0.csv', '.csv')
                if base_name in csvs:
                    continue  # skip duplicate

            if station not in station_folders:
                station_folders[station] = {}
                station_depths[station] = set()
            if folder_name not in station_folders[station]:
                station_folders[station][folder_name] = []

            station_folders[station][folder_name].append(
                (depth, os.path.join(folder_path, csv_name))
            )
            station_depths[station].add(depth)

    if not station_folders:
        print(f'No CSV files found in {input_dir}')
        sys.exit(1)

    total_files = sum(len(files) for folders in station_folders.values() for files in folders.values())
    print(f'Found {total_files} files across {len(station_folders)} stations\n')

    # Process each station
    for station_name in sorted(station_folders.keys()):
        if station_name not in STATIONS:
            print(f'WARNING: Unknown station "{station_name}" -- skipping')
            continue

        global_depths = sorted(station_depths[station_name])
        period_list = [(fn, files) for fn, files in station_folders[station_name].items()]

        process_station(
            station_name,
            STATIONS[station_name],
            period_list,
            output_dir,
            global_depths,
        )

    print(f'\n{"="*60}')
    print('Turkey conversion complete.')


if __name__ == '__main__':
    main()
