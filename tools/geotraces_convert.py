#!/usr/bin/env python3
"""
geotraces_convert.py — A GEOTRACES section's bottles → PRISM station files.

Reads the bottle samples of a GEOTRACES cruise and writes, for PRISM's
GEOTRACES stations (src/modules/geotraces/):

  <out>/section.json   the section, its legs, its stations (cruise, number,
                       position, the times of their casts, deepest sample)
                       and its parameters (label, unit, group, value range)
  <out>/<PARAM>.json   one parameter's bottles: [station, depth m, value, cast]
                       (cast: 0 ultraclean CTD, 1 rosette, 2 brine sampler)

Source handled so far: GA04N leg 1 (cruise 64PE370, RV Pelagia, 2013), from
NIOZ's processed and calibrated bottle file (64PE370BOTTLE_270114.xlsx: CTD,
nutrients, WOCE flags; no positions) and BODC's cruise summary page, whose
CTD casts give each station's position and times (the casts, in time order,
group into the bottle file's stations). The GEOTRACES IDP (all three legs,
trace metals) comes with --idp once downloaded.

Usage:
  python tools/geotraces_convert.py \
      --bottle "C:/xampp/htdocs/GEOTRACE/64PE370BOTTLE_270114.xlsx" \
      --casts  "C:/xampp/htdocs/GEOTRACE/BODC_PE370_cruise_summary.html" \
      --out    data/GEOTRACES/GA04N
"""

import argparse
import html
import json
import math
import os
import re
import sys
from datetime import datetime, timezone

import numpy as np
import openpyxl

FORMAT = 'prism-geotraces/v1'

# Leg 1 of GA04N (BODC cruise summary 13373; GEOTRACES announcement 2013-01-10)
LEG1 = {
    'id': '64PE370',
    'label': 'Leg 1 · 64PE370 · Lisbon → Istanbul',
    'from': 'Lisbon',
    'to': 'Istanbul',
    'start': '2013-05-14',
    'end': '2013-06-05',
}

# The bottle file's parameters PRISM shows: column, label, unit, group,
# originator (the file's PARAMETERS sheet). Each lab value has a WOCE flag
# column after it; CTD values have none.
PARAMETERS = [
    ('CTDTMP', 'Temperature', '°C', 'Hydrography', 'H. van Aken, S. Ober (NIOZ)'),
    ('THETA', 'Potential temperature', '°C', 'Hydrography', 'H. van Aken, S. Ober (NIOZ)'),
    ('CTDSAL', 'Salinity', 'PSU', 'Hydrography', 'H. van Aken, S. Ober (NIOZ)'),
    ('gamma', 'Potential density σθ', 'kg/m³', 'Hydrography', 'H. van Aken, S. Ober (NIOZ)'),
    ('CTDOXY', 'Oxygen (sensor)', 'µmol/kg', 'Hydrography', 'H. van Aken, S. Ober (NIOZ)'),
    ('ATTCOEF', 'Beam attenuation (660 nm)', '1/m', 'Optics', 'H. van Aken, S. Ober (NIOZ)'),
    ('FLUOR', 'Chlorophyll fluorescence', 'µg/L', 'Optics', 'H. van Aken, S. Ober (NIOZ)'),
    ('PHSPHT', 'Phosphate', 'µmol/kg', 'Nutrients', 'J. van Ooijen (NIOZ)'),
    ('SILCAT', 'Silicate', 'µmol/kg', 'Nutrients', 'J. van Ooijen (NIOZ)'),
    ('NITRAT', 'Nitrate', 'µmol/kg', 'Nutrients', 'J. van Ooijen (NIOZ)'),
    ('NITRIT', 'Nitrite', 'µmol/kg', 'Nutrients', 'J. van Ooijen (NIOZ)'),
]

# WOCE water-sample flags kept: 2 acceptable, 6 mean of replicates
GOOD_FLAGS = {2, 6}
# WOCE bottle flag: 4 did not trip correctly
BOTTLE_NOT_TRIPPED = 4
CAST_CODES = {'UCC': 0, 'ROS': 1, 'BRN': 2}
# Casts closer than this (degrees) to the first of a run are one station
STATION_DEG = 0.1
# A cast's own length (ms): BODC gives each cast's start
CAST_MS = 3 * 3600 * 1000


# ── BODC casts ────────────────────────────────────────────────────────

DMS = re.compile(
    r"(\d+)°\s*(\d+)'\s*(\d+)\"\s*([NS])\s+(\d+)°\s*(\d+)'\s*(\d+)\"\s*([EW])"
)


def dms(deg, minutes, seconds, hemi):
    value = int(deg) + int(minutes) / 60 + int(seconds) / 3600
    return -value if hemi in 'SW' else value


def read_bodc_casts(path):
    """The CTD casts of a BODC cruise summary page: [{id, time, lat, lon}] in time order."""
    text = open(path, encoding='utf8', errors='replace').read()
    casts = []
    for row in re.findall(r'<tr[^>]*>(.*?)</tr>', text, flags=re.S):
        cells = [
            html.unescape(re.sub(r'<[^>]+>', '', c)).replace('\xa0', ' ').strip()
            for c in re.findall(r'<t[dh][^>]*>(.*?)</t[dh]>', row, flags=re.S)
        ]
        if len(cells) < 3 or not re.fullmatch(r'\d{6,8}', cells[0]):
            continue
        when = re.fullmatch(r'(\d{4}-\d{2}-\d{2})\s+(\d{2}:\d{2}:\d{2})', cells[1])
        where = DMS.search(cells[2])
        if not when or not where:
            continue
        t = datetime.strptime(f'{when[1]} {when[2]}', '%Y-%m-%d %H:%M:%S').replace(tzinfo=timezone.utc)
        g = where.groups()
        casts.append({
            'id': cells[0],
            'time': int(t.timestamp() * 1000),
            'lat': dms(*g[0:4]),
            'lon': dms(*g[4:8]),
        })
    casts.sort(key=lambda c: c['time'])
    return casts


def group_stations(casts):
    """Consecutive casts at one place: [[cast, …], …] in time order."""
    groups = []
    for c in casts:
        g = groups[-1] if groups else None
        if g and abs(c['lat'] - g[0]['lat']) < STATION_DEG and abs(c['lon'] - g[0]['lon']) < STATION_DEG:
            g.append(c)
        else:
            groups.append([c])
    return groups


# ── NIOZ bottle file ──────────────────────────────────────────────────

def read_bottles(path):
    """Rows of the DATA sheet as dicts; a flag column is named after the column before it."""
    wb = openpyxl.load_workbook(path, read_only=True, data_only=True)
    rows = list(wb['DATA'].iter_rows(values_only=True))
    names = []
    for h in rows[1]:
        names.append(f'{names[-1]}_F' if h == 'F' and names else str(h))
    out = []
    for r in rows[3:]:
        if r is None or all(v is None for v in r):
            continue
        out.append(dict(zip(names, r)))
    return out


def number(v):
    return v if isinstance(v, (int, float)) and math.isfinite(v) else None


# ── Section ───────────────────────────────────────────────────────────

def convert_leg1(bottle_path, casts_path, out_dir):
    rows = read_bottles(bottle_path)
    stations_in_file = sorted({int(r['STN']) for r in rows if r.get('STN') is not None})
    groups = group_stations(read_bodc_casts(casts_path))
    if len(groups) != len(stations_in_file):
        sys.exit(f'{len(groups)} cast groups for {len(stations_in_file)} stations: positions cannot be matched')

    # Casts per station in the bottle file, to check against BODC's
    casts_in_file = {}
    for r in rows:
        casts_in_file.setdefault(int(r['STN']), set()).add(int(r['CAS']))

    stations = []
    index = {}
    for number_, group in zip(stations_in_file, groups):
        lat = float(np.mean([c['lat'] for c in group]))
        lon = float(np.mean([c['lon'] for c in group]))
        n_file = len(casts_in_file[number_])
        if n_file > len(group):
            print(f'  station {number_}: {n_file} casts in the bottle file, {len(group)} at BODC')
        index[number_] = len(stations)
        stations.append({
            'id': f"{LEG1['id']}-{number_:02d}",
            'leg': LEG1['id'],
            'number': number_,
            'lat': round(lat, 5),
            'lon': round(lon, 5),
            'time': group[0]['time'],
            'casts': [c['time'] for c in group],
            'maxDepth': 0,
        })

    parameters = []
    for col, label, unit, group_name, originator in PARAMETERS:
        flag_col = f'{col}_F'
        bottles = []
        for r in rows:
            if r.get('CAST_F') == BOTTLE_NOT_TRIPPED:
                continue
            value = number(r.get(col))
            depth = number(r.get('Depth'))
            if value is None or depth is None:
                continue
            if flag_col in r and r[flag_col] not in GOOD_FLAGS:
                continue
            s = index[int(r['STN'])]
            bottles.append([s, round(depth, 2), round(value, 5), CAST_CODES.get(r.get('CAST'), 1)])
        if not bottles:
            continue
        bottles.sort(key=lambda b: (b[0], b[1]))
        for s, depth, _, _ in bottles:
            stations[s]['maxDepth'] = max(stations[s]['maxDepth'], depth)
        values = np.array([b[2] for b in bottles])
        lo, hi = np.percentile(values, [2, 98])
        file_name = f'{col}.json'
        with open(os.path.join(out_dir, file_name), 'w', encoding='utf8') as f:
            json.dump({'format': FORMAT, 'id': col, 'bottles': bottles}, f, ensure_ascii=False, separators=(',', ':'))
        parameters.append({
            'id': col,
            'label': label,
            'unit': unit,
            'group': group_name,
            'file': file_name,
            'count': len(bottles),
            'stations': len({b[0] for b in bottles}),
            # Colours: 2nd to 98th percentile of every bottle (the Bannock brine, the
            # Marmara surface lie beyond); extent: all of them
            'range': {'min': round(float(lo), 5), 'max': round(float(hi), 5)},
            'extent': {'min': round(float(values.min()), 5), 'max': round(float(values.max()), 5)},
            'originator': originator,
        })
        print(f'  {col:>8}: {len(bottles):>5} bottles at {parameters[-1]["stations"]} stations, '
              f'range {lo:.4g} … {hi:.4g} (all {values.min():.4g} … {values.max():.4g})')

    leg = dict(LEG1, stations=len(stations))
    section = {
        'format': FORMAT,
        'id': 'GA04N',
        'name': 'GEOTRACES GA04N · MedBlack 2013',
        'label': 'GA04N · MedBlack 2013 · RV Pelagia',
        'ship': 'RV Pelagia',
        'chiefScientist': 'Micha J. A. Rijkenberg (NIOZ)',
        'description': (
            'GEOTRACES section GA04N (MedBlack), RV Pelagia, 2013: the bottle samples of each '
            'station, from the surface to its deepest sample. Leg 1 (cruise 64PE370, Lisbon → '
            'Istanbul, 14 May – 5 June 2013): 37 full-depth stations, CTD and nutrients '
            '(processed and calibrated bottle file, NIOZ, version 22 Dec 2013). Station 18 '
            'includes brine of the anoxic Bannock basin (3,277–3,351 m).'
        ),
        'credits': (
            'Data: NIOZ Royal Netherlands Institute for Sea Research, GEOTRACES GA04N (chief '
            'scientist M. J. A. Rijkenberg): CTD H. van Aken, S. Ober; nutrients J. van Ooijen. '
            'Cast positions and times: British Oceanographic Data Centre (BODC), cruise PE370. '
            'GEOTRACES is endorsed by the Scientific Committee on Oceanic Research (SCOR).'
        ),
        'sources': [
            {'label': 'BODC cruise summary 64PE370',
             'url': 'https://www.bodc.ac.uk/resources/inventories/cruise_inventory/report/13373/'},
            {'label': 'Cruise report 64PE370',
             'url': 'https://www.bodc.ac.uk/resources/inventories/cruise_inventory/reports/pelagia_pe370.pdf'},
            {'label': 'BODC GEOTRACES data inventory 64PE370',
             'url': 'https://www.bodc.ac.uk/geotraces/data/inventories/pe370/'},
        ],
        # First cast to 3 h after the last one started (its own length)
        'timeRange': {'min': stations[0]['casts'][0], 'max': stations[-1]['casts'][-1] + CAST_MS},
        'legs': [leg],
        'stations': stations,
        'parameters': parameters,
    }
    with open(os.path.join(out_dir, 'section.json'), 'w', encoding='utf8') as f:
        json.dump(section, f, ensure_ascii=False, indent=1)
    print(f'{len(stations)} stations, {len(parameters)} parameters → {out_dir}')
    return section


def write_bundle(section, out_dir, bundle_path):
    """The bundle file of the section: one entry per station (the layer reads the rest from section.json)."""
    path = out_dir.replace('\\', '/').rstrip('/') + '/section.json'
    entries = [
        {
            'type': 'geotraces-station',
            # As the module names it (stations.js stationName)
            'name': f"Station {st['number']:02d} · {st['leg']}",
            'source': {
                'dataSource': {'type': 'geotraces-section', 'path': path, 'station': st['id']},
                'visualization': {'opacity': 1, 'renderMode': 'linear'},
            },
            'state': {'visible': True},
        }
        for st in section['stations']
    ]
    bundle = {
        'format': 'prism-bundle/v1',
        'label': f"{section['name']} ({section['ship']}, NIOZ): bottle samples of each station",
        'entries': entries,
    }
    with open(bundle_path, 'w', encoding='utf8', newline='\n') as f:
        json.dump(bundle, f, ensure_ascii=False, indent=2)
        f.write('\n')
    print(f'{len(entries)} entries → {bundle_path}')


def main():
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument('--bottle', help="NIOZ's bottle file (leg 1, 64PE370)")
    p.add_argument('--casts', help="BODC's cruise summary page of the same cruise (saved HTML)")
    p.add_argument('--idp', help='GEOTRACES IDP seawater discrete samples (NetCDF)')
    p.add_argument('--out', default='data/GEOTRACES/GA04N')
    p.add_argument('--bundle', default='data/bundles/geotraces.json', help='the bundle file listing its stations')
    a = p.parse_args()
    os.makedirs(a.out, exist_ok=True)
    if a.idp:
        sys.exit('--idp: not handled yet (the IDP is not downloaded)')
    if not (a.bottle and a.casts):
        p.error('give --bottle and --casts')
    section = convert_leg1(a.bottle, a.casts, a.out)
    if a.bundle:
        write_bundle(section, a.out, a.bundle)


if __name__ == '__main__':
    main()
