#!/usr/bin/env python3
"""
ts_convert_malta.py — Convert Malta Tropical Signals CSV data to .bin + .json

Reads hourly temperature CSV files (one per depth per station) from CIESM Malta
loggers at Qawra, Marsalforn, and Qbajjar. Each station becomes a separate
water column dataset with its own JSON + binary output.

Input format:  date_time,temperature  (ISO 8601 dates, hourly)
Output:
  <output_dir>/<station>_wc.json   — metadata
  <output_dir>/<station>_wc.bin    — Float32 (frameCount x numDepths, normalized 0-1)

Usage:
  python ts_convert_malta.py [input_dir] [output_dir]
  Default: data/TS/Malta → data/TS/converted/
"""

import os
import sys
import struct
import json
import math
import re
from datetime import datetime

# ── Station metadata (coordinates placed slightly offshore) ──────────────
STATIONS = {
    'Qawra': {
        'name': 'Qawra Water Column',
        'location': 'Qawra, St. Paul\'s Bay, Malta',
        'lat': 35.98455,
        'lon': 14.44096,
    },
    'Marsalforn': {
        'name': 'Marsalforn Water Column',
        'location': 'Marsalforn, Gozo, Malta',
        'lat': 36.07488,
        'lon': 14.25928,
    },
    'Qbajjar': {
        'name': 'Qbajjar Water Column',
        'location': 'Qbajjar Bay, Gozo, Malta',
        'lat': 36.08468,
        'lon': 14.25576,
    },
}


def parse_filename(filename):
    """Extract station name and depth from filename.
    Pattern: Loggers_at_{Station}_{depth}m.csv
    Returns (station, depth_m) or (None, None).
    """
    m = re.match(r'Loggers_at_(\w+)_(\d+)m\.csv', filename)
    if m:
        return m.group(1), int(m.group(2))
    return None, None


def read_csv(filepath):
    """Read a single CSV file. Returns dict {datetime_str: temperature}."""
    data = {}
    bad = 0
    with open(filepath, 'r') as f:
        header = f.readline()  # skip header
        for line in f:
            line = line.strip()
            if not line:
                continue
            parts = line.split(',')
            if len(parts) < 2:
                bad += 1
                continue
            dt_str = parts[0].strip()
            try:
                temp = float(parts[1].strip())
                if temp < 5 or temp > 35:
                    temp = float('nan')  # Mediterranean bounds — filter sensor anomalies
            except ValueError:
                temp = float('nan')
            data[dt_str] = temp
    if bad:
        print(f'    {bad} unparseable rows')
    return data


def format_period_label(first_dt, last_dt):
    months = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec']
    return f"{months[first_dt.month-1]} {first_dt.year} - {months[last_dt.month-1]} {last_dt.year}"


def process_station(station_name, station_meta, depth_files, output_dir):
    """Process all depth files for one station and write .bin + .json."""
    print(f'\n{"="*60}')
    print(f'Station: {station_name} ({len(depth_files)} depths)')
    print(f'{"="*60}')

    # Sort depths
    depth_files.sort(key=lambda x: x[0])
    depths = [d for d, _ in depth_files]
    num_depths = len(depths)
    print(f'  Depths: {depths}')

    # Read all depth CSVs
    depth_data = {}
    for depth, filepath in depth_files:
        print(f'  Reading {os.path.basename(filepath)} ({depth}m)...')
        depth_data[depth] = read_csv(filepath)
        print(f'    {len(depth_data[depth])} records')

    # Build union of all timestamps across all depths
    all_timestamps = set()
    for d in depths:
        all_timestamps.update(depth_data[d].keys())

    # Parse and sort timestamps
    ts_parsed = []
    for ts_str in all_timestamps:
        try:
            dt = datetime.strptime(ts_str, '%Y-%m-%d %H:%M:%S')
            ts_parsed.append((dt, ts_str))
        except ValueError:
            pass  # skip unparseable
    ts_parsed.sort(key=lambda x: x[0])

    if not ts_parsed:
        print('  ERROR: No valid timestamps found!')
        return

    print(f'  Total unique timestamps: {len(ts_parsed)}')
    print(f'  Range: {ts_parsed[0][1]} -> {ts_parsed[-1][1]}')

    # Detect gaps > 6 hours (for period splitting)
    GAP_THRESHOLD = 6 * 3600  # 6 hours
    period_breaks = [0]  # indices where new periods start
    for i in range(1, len(ts_parsed)):
        gap = (ts_parsed[i][0] - ts_parsed[i-1][0]).total_seconds()
        if gap > GAP_THRESHOLD:
            period_breaks.append(i)
            print(f'  Gap detected at index {i}: {gap/3600:.1f}h ({ts_parsed[i-1][1]} -> {ts_parsed[i][1]})')
    period_breaks.append(len(ts_parsed))  # sentinel

    num_periods = len(period_breaks) - 1
    print(f'  Periods: {num_periods}')

    # Compute global temperature range across all depths
    global_tmin = float('inf')
    global_tmax = float('-inf')
    for d in depths:
        for t in depth_data[d].values():
            if math.isfinite(t):
                global_tmin = min(global_tmin, t)
                global_tmax = max(global_tmax, t)

    print(f'  Temperature range: {global_tmin:.3f} - {global_tmax:.3f} \u00b0C')

    margin = (global_tmax - global_tmin) * 0.02
    norm_min = global_tmin - margin
    norm_max = global_tmax + margin
    norm_range = norm_max - norm_min

    # Process each period
    station_key = station_name.lower()
    periods_meta = []
    total_frames = 0

    for p_idx in range(num_periods):
        start_i = period_breaks[p_idx]
        end_i = period_breaks[p_idx + 1]
        period_ts = ts_parsed[start_i:end_i]
        frame_count = len(period_ts)

        first_dt = period_ts[0][0]
        last_dt = period_ts[-1][0]
        first_epoch = first_dt.timestamp()
        last_epoch = last_dt.timestamp()

        # Period code from dates
        period_code = f'{first_dt.year}{first_dt.month:02d}-{last_dt.year}{last_dt.month:02d}'
        period_label = format_period_label(first_dt, last_dt)

        # Write binary: frameCount x numDepths Float32
        if num_periods > 1:
            bin_name = f'{station_key}_{period_code}.bin'
        else:
            bin_name = f'{station_key}_wc.bin'
        bin_path = os.path.join(output_dir, bin_name)
        bin_data = bytearray(frame_count * num_depths * 4)

        valid_count = 0
        nan_count = 0

        for i, (dt, ts_str) in enumerate(period_ts):
            for j, depth in enumerate(depths):
                raw = depth_data[depth].get(ts_str, float('nan'))
                if math.isfinite(raw):
                    norm = (raw - norm_min) / norm_range
                    norm = max(0.0, min(1.0, norm))
                    valid_count += 1
                else:
                    norm = float('nan')
                    nan_count += 1
                offset = (i * num_depths + j) * 4
                struct.pack_into('<f', bin_data, offset, norm)

        with open(bin_path, 'wb') as f:
            f.write(bin_data)

        period_meta = {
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
        }
        periods_meta.append(period_meta)
        total_frames += frame_count

        print(f'  {bin_name}: {frame_count} frames, {period_label}, '
              f'{valid_count} valid / {nan_count} NaN ({len(bin_data)/1024:.0f} KB)')

    # Compute seafloor depth from max sensor depth
    seafloor = max(depths) + 1.0

    # Write metadata JSON
    meta = {
        'station': {
            'name': station_meta['name'],
            'location': station_meta['location'],
            'lat': station_meta['lat'],
            'lon': station_meta['lon'],
            'seafloorDepth': seafloor,
        },
        'depths': depths,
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
        'country': 'Malta',
    }

    json_path = os.path.join(output_dir, f'{station_key}_wc.json')
    with open(json_path, 'w') as fp:
        json.dump(meta, fp, indent=2)

    print(f'\n  [OK] {json_path}')
    print(f'  Total: {len(periods_meta)} period(s), {total_frames} frames, '
          f'{num_depths} depths')


def main():
    input_dir = sys.argv[1] if len(sys.argv) > 1 else os.path.join('data', 'TS', 'Malta')
    output_dir = sys.argv[2] if len(sys.argv) > 2 else os.path.join('data', 'TS', 'converted')

    if not os.path.isdir(input_dir):
        print(f'Error: Input directory not found: {input_dir}')
        sys.exit(1)

    os.makedirs(output_dir, exist_ok=True)

    # Scan CSV files and group by station
    station_files = {}  # {station_name: [(depth, filepath), ...]}
    for fname in sorted(os.listdir(input_dir)):
        if not fname.endswith('.csv'):
            continue
        station, depth = parse_filename(fname)
        if station is None:
            print(f'Skipping unrecognized file: {fname}')
            continue
        if station not in station_files:
            station_files[station] = []
        station_files[station].append((depth, os.path.join(input_dir, fname)))

    if not station_files:
        print(f'No CSV files found in {input_dir}')
        sys.exit(1)

    print(f'Found {sum(len(v) for v in station_files.values())} files '
          f'across {len(station_files)} stations\n')

    # Process each station
    for station_name in sorted(station_files.keys()):
        if station_name not in STATIONS:
            print(f'\nWARNING: Unknown station "{station_name}" — skipping')
            continue
        process_station(
            station_name,
            STATIONS[station_name],
            station_files[station_name],
            output_dir,
        )

    print(f'\n{"="*60}')
    print('Conversion complete.')


if __name__ == '__main__':
    main()
