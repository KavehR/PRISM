#!/usr/bin/env python3
"""
ts_convert.py — Convert CIESM Tropical Signals XLS water column data to .bin + .json

Reads hourly temperature time series from Portovenere (La Spezia) mooring buoy.
Each XLS file becomes a separate period (sub-layer) with its own binary and date range.

Output:
  <output_dir>/la_spezia_YYYYMM-YYYYMM.bin  — per-period Float32 (frameCount × 4 depths, normalized 0-1)
  <output_dir>/la_spezia_wc.json             — consolidated metadata with per-period entries + hierarchy

Usage:
  python ts_convert.py [input_dir] [output_dir]
  Default: data/TS/ITALY → data/TS/converted/
"""

import os
import sys
import struct
import json
import math
from datetime import datetime

import xlrd

# Station metadata
STATION = {
    'name': 'La Spezia Water Column',
    'location': 'Portovenere, La Spezia, Italy',
    'buoy': 'S.Pietro',
    'lat': 44.046833,   # 44°02.810'N
    'lon': 9.832117,    # 9°49.927'E
    'seafloorDepth': 20.9,
}

DEPTHS = [5, 10, 15, 20]  # meters
NUM_DEPTHS = len(DEPTHS)

# Column indices in XLS files (0-based)
COL_DATE = 1
TEMP_COLS = [2, 3, 4, 5]  # 5m, 10m, 15m, 20m

# Quality flag row (row index 0), data starts at row 3
QF_ROW = 0
DATA_START_ROW = 3


def parse_date(val, book_datemode):
    """Parse date from either Excel serial number or text string."""
    if isinstance(val, float) and val > 10000:
        try:
            dt = xlrd.xldate_as_tuple(val, book_datemode)
            return datetime(*dt)
        except Exception:
            return None
    if isinstance(val, str):
        val = val.strip()
        if not val:
            return None
        for fmt in [
            '%d/%m/%Y %H.%M.%S',
            '%d/%m/%Y %H:%M:%S',
            '%d/%m/%Y %H.%M',
            '%d/%m/%Y %H:%M',
            '%Y-%m-%d %H:%M:%S',
            '%m/%d/%Y %H:%M:%S',
        ]:
            try:
                return datetime.strptime(val, fmt)
            except ValueError:
                continue
    return None


def read_xls_file(filepath):
    """Read a single XLS file and return list of (datetime, [t5, t10, t15, t20])."""
    fname = os.path.basename(filepath)
    print(f'  Reading: {fname}')
    book = xlrd.open_workbook(filepath)
    sheet = book.sheet_by_index(0)

    # Read quality flags from row 0
    qf = {}
    if sheet.nrows > QF_ROW:
        for col_idx, depth in zip(TEMP_COLS, DEPTHS):
            try:
                val = sheet.cell_value(QF_ROW, col_idx)
                qf[depth] = float(val) if val != '' else 0.0
            except (IndexError, ValueError):
                qf[depth] = 0.0

    print(f'    Quality flags: {qf}')

    records = []
    bad_dates = 0
    for row_idx in range(DATA_START_ROW, sheet.nrows):
        date_val = sheet.cell_value(row_idx, COL_DATE)
        dt = parse_date(date_val, book.datemode)
        if dt is None:
            bad_dates += 1
            continue

        temps = []
        for col_idx, depth in zip(TEMP_COLS, DEPTHS):
            try:
                val = sheet.cell_value(row_idx, col_idx)
                if val == '' or val is None:
                    temps.append(float('nan'))
                else:
                    t = float(val)
                    if qf.get(depth, 0) < 0 or t < -10 or t > 50:
                        temps.append(float('nan'))
                    else:
                        temps.append(t)
            except (IndexError, ValueError):
                temps.append(float('nan'))

        records.append((dt, temps))

    if bad_dates > 0:
        print(f'    Skipped {bad_dates} rows with unparseable dates')
    print(f'    Read {len(records)} valid records')
    return records


def format_period_label(first_dt, last_dt):
    """Generate a human-readable period label like 'Jun 2013 – Oct 2013'."""
    months = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec']
    return f"{months[first_dt.month-1]} {first_dt.year} \u2013 {months[last_dt.month-1]} {last_dt.year}"


def main():
    input_dir = sys.argv[1] if len(sys.argv) > 1 else os.path.join('data', 'TS', 'ITALY')
    output_dir = sys.argv[2] if len(sys.argv) > 2 else os.path.join('data', 'TS', 'converted')

    if not os.path.isdir(input_dir):
        print(f'Error: Input directory not found: {input_dir}')
        sys.exit(1)

    os.makedirs(output_dir, exist_ok=True)

    # Find all data XLS files (exclude sensor spec sheet)
    xls_files = sorted([
        f for f in os.listdir(input_dir)
        if f.endswith('.xls') and f.startswith('ita_')
    ])

    if not xls_files:
        print(f'No data files found in {input_dir}')
        sys.exit(1)

    print(f'Found {len(xls_files)} data files\n')

    # First pass: read all files to compute global temperature range for normalization
    all_file_records = []
    global_tmin = float('inf')
    global_tmax = float('-inf')

    for f in xls_files:
        records = read_xls_file(os.path.join(input_dir, f))
        # Sort and deduplicate
        records.sort(key=lambda r: r[0])
        deduped = []
        prev_dt = None
        for dt, temps in records:
            if prev_dt and dt == prev_dt:
                continue
            deduped.append((dt, temps))
            prev_dt = dt
        all_file_records.append((f, deduped))

        for dt, temps in deduped:
            for t in temps:
                if not math.isnan(t):
                    global_tmin = min(global_tmin, t)
                    global_tmax = max(global_tmax, t)

    print(f'\nGlobal temperature range: {global_tmin:.2f} \u2013 {global_tmax:.2f} \u00b0C')

    # Normalization with small margin
    margin = (global_tmax - global_tmin) * 0.02
    norm_min = global_tmin - margin
    norm_max = global_tmax + margin
    norm_range = norm_max - norm_min

    # Second pass: write per-period binary files and collect metadata
    periods = []
    total_frames = 0

    for filename, records in all_file_records:
        if not records:
            print(f'  Skipping empty: {filename}')
            continue

        # Extract period code from filename: ita_la-spezia_portovenere_YYYYMM-YYYYMM_allm_qf.xls
        parts = filename.replace('.xls', '').split('_')
        period_code = parts[3] if len(parts) > 3 else 'unknown'  # e.g., '201306-201310'

        first_dt = records[0][0]
        last_dt = records[-1][0]
        first_epoch = first_dt.timestamp()  # Unix epoch seconds
        last_epoch = last_dt.timestamp()
        frame_count = len(records)

        # Build per-frame timestamps (Unix epoch seconds)
        timestamps = [r[0].timestamp() for r in records]

        # Write binary: frameCount × 4 Float32 (normalized 0-1)
        bin_name = f'la_spezia_{period_code}.bin'
        bin_path = os.path.join(output_dir, bin_name)
        bin_data = bytearray(frame_count * NUM_DEPTHS * 4)

        valid_count = 0
        nan_count = 0
        for i, (dt, temps) in enumerate(records):
            for j, t in enumerate(temps):
                if math.isnan(t):
                    norm = 0.5  # midpoint for missing data
                    nan_count += 1
                else:
                    norm = (t - norm_min) / norm_range
                    norm = max(0.0, min(1.0, norm))
                    valid_count += 1
                offset = (i * NUM_DEPTHS + j) * 4
                struct.pack_into('<f', bin_data, offset, norm)

        with open(bin_path, 'wb') as f:
            f.write(bin_data)

        period_label = format_period_label(first_dt, last_dt)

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
        periods.append(period_meta)
        total_frames += frame_count

        print(f'  {bin_name}: {frame_count} frames, {period_label}, '
              f'{valid_count} valid / {nan_count} NaN')

    # Write consolidated metadata JSON
    meta = {
        'station': STATION,
        'depths': DEPTHS,
        'numDepths': NUM_DEPTHS,
        'totalFrames': total_frames,
        'periodCount': len(periods),
        'periods': periods,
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
    }

    json_path = os.path.join(output_dir, 'la_spezia_wc.json')
    with open(json_path, 'w') as fp:
        json.dump(meta, fp, indent=2)
    print(f'\nWrote {json_path}')
    print(f'Total: {len(periods)} periods, {total_frames} frames')
    print('Conversion complete.')


if __name__ == '__main__':
    main()
