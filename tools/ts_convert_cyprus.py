#!/usr/bin/env python3
"""
ts_convert_cyprus.py -- Convert Cyprus Tropical Signals XLS/XLSX data to .bin + .json

Reads hourly temperature from Cavo Greco (Ayia Napa) mooring loggers.
Handles both .xls (xlrd) and .xlsx (openpyxl) formats.

Output:
  <output_dir>/cavo_greco_wc.json
  <output_dir>/cavo_greco_<period>.bin

Usage:
  python ts_convert_cyprus.py [input_dir] [output_dir]
  Default: data/TS/Cyprus -> data/TS/converted/
"""

import os
import sys
import struct
import json
import math
import re
from datetime import datetime, timedelta

STATION = {
    'name': 'Cavo Greco Water Column',
    'location': 'Cavo Greco, Ayia Napa, Cyprus',
    'lat': 34.95625,    # 34d57.375'N
    'lon': 34.06443,    # 34d03.866'E
    'seafloorDepth': 41.0,
}

# Depth labels from row 0 contain European comma: "7,5m" -> 7.5
def parse_depth_labels(labels):
    """Parse depth labels like '201205_05m', '201205_7,5m' -> [5.0, 7.5, ...]"""
    depths = []
    for label in labels:
        if not label or not isinstance(label, str):
            continue
        m = re.search(r'(\d+[,.]?\d*)m', label)
        if m:
            d = m.group(1).replace(',', '.')
            depths.append(float(d))
    return depths


def read_xls_file(filepath):
    """Read .xls file with xlrd. Returns (depths, records, tz_offset_hours)."""
    import xlrd
    print(f'  Reading XLS: {os.path.basename(filepath)}')
    book = xlrd.open_workbook(filepath)
    sheet = book.sheet_by_index(0)

    # Row 0: depth labels (columns 2+)
    depth_labels = [str(sheet.cell_value(0, c)) for c in range(2, sheet.ncols)]
    depths = parse_depth_labels(depth_labels)
    num_depths = len(depths)
    print(f'    Depths: {depths}')

    # Row 1: header - extract timezone
    header = str(sheet.cell_value(1, 1))
    tz_match = re.search(r'GMT([+-]\d+)', header)
    tz_offset = int(tz_match.group(1)) if tz_match else 0
    print(f'    Timezone: GMT{tz_offset:+d}')

    # Row 2: quality flags
    qf = []
    for c in range(2, 2 + num_depths):
        try:
            val = str(sheet.cell_value(2, c)).strip()
            m = re.search(r'QF\s*=\s*([+-]?\d+)', val)
            qf.append(int(m.group(1)) if m else 1)
        except Exception:
            qf.append(1)
    print(f'    QF: {qf}')

    # Row 3+: data
    records = []
    for row_idx in range(3, sheet.nrows):
        date_val = sheet.cell_value(row_idx, 1)
        dt = None
        if isinstance(date_val, float) and date_val > 10000:
            try:
                tup = xlrd.xldate_as_tuple(date_val, book.datemode)
                dt = datetime(*tup) - timedelta(hours=tz_offset)  # convert to UTC
            except Exception:
                pass
        elif isinstance(date_val, str) and date_val.strip():
            for fmt in ['%Y-%m-%d %H:%M:%S', '%d/%m/%Y %H:%M:%S', '%m/%d/%Y %H:%M:%S',
                        '%d/%m/%Y %H.%M.%S', '%d/%m/%Y %H.%M']:
                try:
                    dt = datetime.strptime(date_val.strip(), fmt) - timedelta(hours=tz_offset)
                    break
                except ValueError:
                    pass
        if dt is None:
            continue

        temps = []
        for j in range(num_depths):
            try:
                val = sheet.cell_value(row_idx, 2 + j)
                if val == '' or val is None:
                    temps.append(float('nan'))
                else:
                    t = float(val)
                    temps.append(t if 5 <= t <= 40 else float('nan'))
            except (ValueError, IndexError):
                temps.append(float('nan'))
        records.append((dt, temps))

    print(f'    {len(records)} records')
    return depths, records, tz_offset


def read_xlsx_file(filepath):
    """Read .xlsx file with openpyxl. Returns (depths, records, tz_offset_hours)."""
    import openpyxl
    print(f'  Reading XLSX: {os.path.basename(filepath)}')
    wb = openpyxl.load_workbook(filepath, data_only=True)
    ws = wb.active

    rows = list(ws.iter_rows(values_only=True))
    if len(rows) < 4:
        return [], [], 0

    # Row 0: depth labels
    depth_labels = [str(c) if c else '' for c in rows[0][2:]]
    depths = parse_depth_labels(depth_labels)
    num_depths = len(depths)
    print(f'    Depths: {depths}')

    # Row 1: header - timezone
    header = str(rows[1][1]) if rows[1][1] else ''
    tz_match = re.search(r'GMT([+-]\d+)', header)
    tz_offset = int(tz_match.group(1)) if tz_match else 0
    print(f'    Timezone: GMT{tz_offset:+d}')

    # Row 2: QF
    qf = []
    for c in rows[2][2:2+num_depths]:
        val = str(c).strip() if c else ''
        m = re.search(r'QF\s*=\s*([+-]?\d+)', val)
        qf.append(int(m.group(1)) if m else 1)
    print(f'    QF: {qf}')

    # Row 3+: data
    records = []
    for row in rows[3:]:
        if row[1] is None or row[1] == '':
            continue
        dt = None
        date_val = row[1]
        if isinstance(date_val, datetime):
            dt = date_val - timedelta(hours=tz_offset)
        elif isinstance(date_val, str):
            date_val = date_val.strip()
            if not date_val:
                continue
            for fmt in ['%Y-%m-%d %H:%M:%S', '%d/%m/%Y %H:%M:%S', '%m/%d/%Y %H:%M:%S']:
                try:
                    dt = datetime.strptime(date_val, fmt) - timedelta(hours=tz_offset)
                    break
                except ValueError:
                    pass
        if dt is None:
            continue

        temps = []
        for j in range(num_depths):
            try:
                val = row[2 + j]
                if val is None or val == '':
                    temps.append(float('nan'))
                else:
                    t = float(val)
                    temps.append(t if 5 <= t <= 40 else float('nan'))
            except (ValueError, IndexError):
                temps.append(float('nan'))
        records.append((dt, temps))

    print(f'    {len(records)} records')
    return depths, records, tz_offset


def format_period_label(first_dt, last_dt):
    months = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec']
    return f"{months[first_dt.month-1]} {first_dt.year} - {months[last_dt.month-1]} {last_dt.year}"


def main():
    input_dir = sys.argv[1] if len(sys.argv) > 1 else os.path.join('data', 'TS', 'Cyprus')
    output_dir = sys.argv[2] if len(sys.argv) > 2 else os.path.join('data', 'TS', 'converted')
    os.makedirs(output_dir, exist_ok=True)

    # Find data files (exclude location file)
    data_files = sorted([
        f for f in os.listdir(input_dir)
        if (f.endswith('.xls') or f.endswith('.xlsx')) and f.startswith('cyp_')
    ])

    if not data_files:
        print(f'No data files found in {input_dir}')
        sys.exit(1)

    print(f'Found {len(data_files)} data files\n')

    # Read all files
    all_depths = None
    all_file_records = []
    global_tmin = float('inf')
    global_tmax = float('-inf')

    for f in data_files:
        fpath = os.path.join(input_dir, f)
        if f.endswith('.xlsx'):
            depths, records, tz = read_xlsx_file(fpath)
        else:
            depths, records, tz = read_xls_file(fpath)

        if all_depths is None:
            all_depths = depths
        elif depths != all_depths:
            print(f'  WARNING: depth mismatch {depths} vs {all_depths} -- using first')

        # Sort and dedup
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
                if math.isfinite(t):
                    global_tmin = min(global_tmin, t)
                    global_tmax = max(global_tmax, t)

    num_depths = len(all_depths)
    # Convert float depths to display: 7.5 -> 7.5, 5.0 -> 5
    display_depths = [int(d) if d == int(d) else d for d in all_depths]

    print(f'\nDepths: {display_depths} ({num_depths} levels)')
    print(f'Temperature range: {global_tmin:.3f} - {global_tmax:.3f} C')

    margin = (global_tmax - global_tmin) * 0.02
    norm_min = global_tmin - margin
    norm_max = global_tmax + margin
    norm_range = norm_max - norm_min

    # Write per-period binary files
    station_key = 'cavo_greco'
    periods = []
    total_frames = 0

    for filename, records in all_file_records:
        if not records:
            continue

        parts = filename.replace('.xls', '').replace('.xlsx', '').split('_')
        # cyp_ayia-napa_cavo greco_201205-201211_allm_qf -> period = 201205-201211
        period_code = None
        for p in parts:
            if re.match(r'\d{6}-\d{6}', p):
                period_code = p
                break
        if not period_code:
            period_code = f'{records[0][0].year}{records[0][0].month:02d}-{records[-1][0].year}{records[-1][0].month:02d}'

        first_dt = records[0][0]
        last_dt = records[-1][0]
        frame_count = len(records)

        bin_name = f'{station_key}_{period_code}.bin'
        bin_path = os.path.join(output_dir, bin_name)
        bin_data = bytearray(frame_count * num_depths * 4)

        valid_count = 0
        nan_count = 0
        for i, (dt, temps) in enumerate(records):
            for j, t in enumerate(temps):
                if math.isfinite(t):
                    norm = max(0.0, min(1.0, (t - norm_min) / norm_range))
                    valid_count += 1
                else:
                    norm = float('nan')
                    nan_count += 1
                struct.pack_into('<f', bin_data, (i * num_depths + j) * 4, norm)

        with open(bin_path, 'wb') as f:
            f.write(bin_data)

        period_label = format_period_label(first_dt, last_dt)
        periods.append({
            'periodCode': period_code,
            'label': period_label,
            'binFile': bin_name,
            'frameCount': frame_count,
            'firstTimestamp': first_dt.isoformat() + 'Z',
            'lastTimestamp': last_dt.isoformat() + 'Z',
            'firstEpoch': first_dt.timestamp(),
            'lastEpoch': last_dt.timestamp(),
            'byteLength': len(bin_data),
            'validValues': valid_count,
            'nanValues': nan_count,
        })
        total_frames += frame_count
        print(f'  {bin_name}: {frame_count} frames, {period_label}, '
              f'{valid_count} valid / {nan_count} NaN ({len(bin_data)//1024} KB)')

    # Write JSON
    meta = {
        'station': STATION,
        'depths': display_depths,
        'numDepths': num_depths,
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
        'country': 'Cyprus',
    }

    json_path = os.path.join(output_dir, f'{station_key}_wc.json')
    with open(json_path, 'w') as fp:
        json.dump(meta, fp, indent=2)

    print(f'\nWrote {json_path}')
    print(f'Total: {len(periods)} periods, {total_frames} frames, {num_depths} depths')
    print('Conversion complete.')


if __name__ == '__main__':
    main()
