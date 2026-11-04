#!/usr/bin/env python3
"""
geotraces_convert.py — A GEOTRACES section's bottles → PRISM station files.

Reads the bottle samples of a GEOTRACES section and writes, for PRISM's
GEOTRACES stations (src/modules/geotraces/):

  <out>/section.json   the section, its legs, its stations (cruise, number,
                       position, when it was sampled, deepest sample) and its
                       parameters (label, unit, group, value range, originators)
  <out>/<PARAM>.json   one parameter's bottles: [station, depth m, value, cast]
                       (cast: 0 ultraclean CTD, 1 rosette, 2 brine sampler)
  the bundle file      one entry per station (data/bundles/geotraces.json)

Sources:
  --idp NC     the GEOTRACES IDP's seawater discrete samples (NetCDF; IDP2025:
               GEOTRACES_IDP2025_Seawater.nc, its infos/ notes beside it for
               the originators): GA04N's three legs (RV Pelagia, 2013), CTD,
               nutrients, trace metals and isotopes
  --bottle XLSX --casts HTML
               leg 1 alone (cruise 64PE370), from NIOZ's processed bottle file
               (64PE370BOTTLE_270114.xlsx: CTD, optics, nutrients; no
               positions) and BODC's cruise summary page (each cast's position
               and start; the casts, in time order, group into the stations)

Usage:
  python tools/geotraces_convert.py --idp "C:/xampp/htdocs/GEOTRACE/IDP2025/GEOTRACES_IDP2025_Seawater.nc"
  python tools/geotraces_convert.py --bottle "C:/xampp/htdocs/GEOTRACE/64PE370BOTTLE_270114.xlsx" \
      --casts "C:/xampp/htdocs/GEOTRACE/BODC_PE370_cruise_summary.html"
"""

import argparse
import glob
import html
import json
import math
import os
import re
import sys
from datetime import datetime, timezone

import numpy as np

FORMAT = 'prism-geotraces/v1'
# A cast's own length (ms): BODC gives each cast's start
CAST_MS = 3 * 3600 * 1000

# GA04N, RV Pelagia 2013 (BODC cruise summaries 13373-13375): the IDP's cruise
# names, PRISM's (NIOZ's expocodes), legs
LEGS = [
    {'idp': 'PE370', 'id': '64PE370', 'label': 'Leg 1 · 64PE370 · Lisbon → Istanbul',
     'from': 'Lisbon', 'to': 'Istanbul', 'start': '2013-05-14', 'end': '2013-06-05'},
    {'idp': 'PE373', 'id': '64PE373', 'label': 'Leg 2 · 64PE373 · Black Sea',
     'from': 'Istanbul', 'to': 'Istanbul', 'start': '2013-07-13', 'end': '2013-07-25'},
    {'idp': 'PE374', 'id': '64PE374', 'label': 'Leg 3 · 64PE374 · Istanbul → Lisbon',
     'from': 'Istanbul', 'to': 'Lisbon', 'start': '2013-07-25', 'end': '2013-08-11'},
]

SECTION = {
    'format': FORMAT,
    'id': 'GA04N',
    'name': 'GEOTRACES GA04N · MedBlack 2013',
    'label': 'GA04N · MedBlack 2013 · RV Pelagia',
    'ship': 'RV Pelagia',
    'chiefScientist': 'Micha J. A. Rijkenberg (NIOZ)',
}

IDP_DOI = '10.5285/42c92148-8d03-8be6-e063-7086abc09f0c'
# The Fair Data Use Statement's citation and acknowledgement (IDP2025)
IDP_CREDITS = (
    'Data: GEOTRACES Intermediate Data Product Group (2025). The GEOTRACES Intermediate Data '
    f'Product 2025 (IDP2025). NERC EDS British Oceanographic Data Centre NOC. doi:{IDP_DOI}. '
    'Section GA04N, RV Pelagia (NIOZ), chief scientist M. J. A. Rijkenberg, GEOTRACES scientist '
    'H. J. W. de Baar. The GEOTRACES 2025 Intermediate Data Product (IDP2025) represents an '
    'international collaboration and is endorsed by the Scientific Committee on Oceanic Research '
    '(SCOR). The many researchers and funding agencies responsible for the collection of data and '
    'quality control are thanked for their contributions to the IDP2025.'
)

# The IDP's parameters PRISM shows: variable, PRISM id, label, unit, group.
# The ids of the bottle-file route are kept (CTDTMP, PHSPHT, …).
IDP_PARAMETERS = [
    ('CTDTMP_UP_T_VALUE_SENSOR', 'CTDTMP', 'Temperature', '°C', 'Hydrography'),
    ('CTDSAL_UP_D_CONC_SENSOR', 'CTDSAL', 'Salinity', 'PSS-78', 'Hydrography'),
    ('CTDOXY_UP_D_CONC_SENSOR', 'CTDOXY', 'Oxygen (sensor)', 'µmol/kg', 'Hydrography'),
    ('PHOSPHATE_D_CONC', 'PHSPHT', 'Phosphate', 'µmol/kg', 'Nutrients'),
    ('SILICATE_D_CONC', 'SILCAT', 'Silicate', 'µmol/kg', 'Nutrients'),
    ('NITRATE_D_CONC', 'NITRAT', 'Nitrate', 'µmol/kg', 'Nutrients'),
    ('NITRITE_D_CONC', 'NITRIT', 'Nitrite', 'µmol/kg', 'Nutrients'),
    ('Fe_D_CONC', 'Fe', 'Dissolved iron (Fe)', 'nmol/kg', 'Trace metals'),
    ('Al_D_CONC', 'Al', 'Dissolved aluminium (Al)', 'nmol/kg', 'Trace metals'),
    ('Mn_D_CONC', 'Mn', 'Dissolved manganese (Mn)', 'nmol/kg', 'Trace metals'),
    ('Zn_D_CONC', 'Zn', 'Dissolved zinc (Zn)', 'nmol/kg', 'Trace metals'),
    ('Ni_D_CONC', 'Ni', 'Dissolved nickel (Ni)', 'nmol/kg', 'Trace metals'),
    ('Cd_D_CONC', 'Cd', 'Dissolved cadmium (Cd)', 'nmol/kg', 'Trace metals'),
    ('Co_D_CONC', 'Co', 'Dissolved cobalt (Co)', 'pmol/kg', 'Trace metals'),
    ('Pb_D_CONC', 'Pb', 'Dissolved lead (Pb)', 'pmol/kg', 'Trace metals'),
    ('Y_D_CONC', 'Y', 'Dissolved yttrium (Y)', 'pmol/kg', 'Trace metals'),
    ('La_D_CONC', 'La', 'Dissolved lanthanum (La)', 'pmol/kg', 'Trace metals'),
    ('LFe_CSV10TAC_D_CONC', 'LFe', 'Fe-binding ligands', 'nmol/kg', 'Iron binding'),
    ('LFe_CSV10TAC_D_LogK', 'LFeLogK', 'Fe-ligand stability (log K)', '', 'Iron binding'),
    ('Hg_D_CONC', 'Hg', 'Dissolved mercury (Hg)', 'pmol/kg', 'Mercury'),
    ('Hg_Me_D_CONC', 'MeHg', 'Methylmercury', 'pmol/kg', 'Mercury'),
    ('Zn_66_64_D_DELTA', 'dZn66', 'δ⁶⁶Zn', '‰', 'Isotopes'),
    ('Ni_60_58_D_DELTA', 'dNi60', 'δ⁶⁰Ni', '‰', 'Isotopes'),
]

# SeaDataNet quality codes (ASCII) kept: 0 no QC, 1 good, 2 probably good, 5 changed
IDP_GOOD_QC = {ord('0'), ord('1'), ord('2'), ord('5')}
IDP_CASTS = {'UCCTD': 0, 'CTD': 1}


# ── Writing ───────────────────────────────────────────────────────────

def write_section(meta, legs, stations, parameters, out_dir):
    """
    Write section.json and one bottle file per parameter (those with bottles).
    `parameters`: [{id, label, unit, group, originator, bottles: [[s, depth, value, cast], …]}].
    Each station's deepest sample is its column's bottom.
    """
    for old in glob.glob(os.path.join(out_dir, '*.json')):
        os.remove(old)
    for st in stations:
        st['maxDepth'] = 0
    written = []
    for p in parameters:
        bottles = sorted(p['bottles'], key=lambda b: (b[0], b[1]))
        if not bottles:
            continue
        for s, depth, _, _ in bottles:
            stations[s]['maxDepth'] = max(stations[s]['maxDepth'], depth)
        values = np.array([b[2] for b in bottles])
        lo, hi = np.percentile(values, [2, 98])
        file_name = f"{p['id']}.json"
        with open(os.path.join(out_dir, file_name), 'w', encoding='utf8') as f:
            json.dump({'format': FORMAT, 'id': p['id'], 'bottles': bottles}, f, ensure_ascii=False,
                      separators=(',', ':'))
        entry = {k: p[k] for k in ('id', 'label', 'unit', 'group')}
        entry.update({
            'file': file_name,
            'count': len(bottles),
            'stations': len({b[0] for b in bottles}),
            # Colours: 2nd to 98th percentile of every bottle; extent: all of them
            'range': {'min': round(float(lo), 6), 'max': round(float(hi), 6)},
            'extent': {'min': round(float(values.min()), 6), 'max': round(float(values.max()), 6)},
            # Colour scale Auto: logarithmic over more than two decades (the Black Sea's
            # anoxic water holds 10-5000 times the Mediterranean's nutrients and metals)
            'scale': 'log' if lo > 0 and hi / lo > 100 else 'linear',
        })
        if p.get('originator'):
            entry['originator'] = p['originator']
        written.append(entry)
        legs_of = {}
        for s, _, v, _ in bottles:
            legs_of.setdefault(stations[s]['leg'], []).append(v)
        per_leg = ', '.join(f'{k} {np.percentile(v, 50):.4g}' for k, v in legs_of.items())
        print(f"  {p['id']:>8}: {len(bottles):>5} bottles at {entry['stations']:>2} stations, "
              f"range {lo:.4g} … {hi:.4g} (all {values.min():.4g} … {values.max():.4g}; medians {per_leg})")
    used = [st for st in stations]
    section = dict(meta)
    section.update({
        'timeRange': {'min': min(st['span'][0] for st in used), 'max': max(st['span'][1] for st in used)},
        'legs': [dict({k: v for k, v in leg.items() if k != 'idp'},
                      stations=sum(1 for st in used if st['leg'] == leg['id'])) for leg in legs],
        'stations': used,
        'parameters': written,
    })
    with open(os.path.join(out_dir, 'section.json'), 'w', encoding='utf8') as f:
        json.dump(section, f, ensure_ascii=False, indent=1)
    print(f'{len(used)} stations, {len(written)} parameters → {out_dir}')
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


# ── GEOTRACES IDP ─────────────────────────────────────────────────────

def idp_originators(infos_dir, variable, cruises):
    """The originators the IDP's notes name for a variable on these cruises (infos/<cruise>_<var>_*.html)."""
    names = []
    for cruise in cruises:
        for f in sorted(glob.glob(os.path.join(infos_dir, f'{cruise}_{variable}_*.html'))):
            text = open(f, encoding='utf8', errors='replace').read()
            block = re.search(r'Data Originators and Methods(.*?)Link to detailed', text, flags=re.S)
            if not block:
                continue
            for name in re.findall(r'>([^<>]+)<', block.group(1)):
                name = html.unescape(name).strip(' \n•|')
                if name and name not in names and not name.startswith('Data Originators'):
                    names.append(name)
    return ', '.join(names)


def convert_idp(nc_path, out_dir):
    import netCDF4

    ds = netCDF4.Dataset(nc_path)
    infos = os.path.join(os.path.dirname(nc_path), 'infos')

    def strings(name, idx=None):
        v = ds.variables[name][:] if idx is None else ds.variables[name][idx]
        v = v.filled(b' ') if hasattr(v, 'filled') else v
        return np.char.strip(netCDF4.chartostring(v))

    section_ids = strings('cruise_id')
    cruise_names = strings('Operator_s_Cruise_Name')
    by_idp = {leg['idp']: leg for leg in LEGS}
    stations = []
    rows = []  # IDP station index of each PRISM station
    for leg in LEGS:
        found = np.where((section_ids == SECTION['id']) & (cruise_names == leg['idp']))[0]
        numbers = strings('station_id', found)
        for i, num in sorted(zip(found, numbers), key=lambda x: int(x[1])):
            rows.append(i)
    rows = np.array(rows)
    numbers = strings('station_id', rows)
    cruises = cruise_names[rows]
    lon = np.asarray(ds.variables['longitude'][rows], dtype=float)
    lat = np.asarray(ds.variables['latitude'][rows], dtype=float)
    bottom = ds.variables['Bot_Depth'][rows]
    duration = ds.variables['Duration'][rows]
    tvar = ds.variables['date_time']
    times = netCDF4.num2date(tvar[rows], tvar.units, only_use_cftime_datetimes=False)
    for k, i in enumerate(rows):
        leg = by_idp[cruises[k]]
        t = int(times[k].replace(tzinfo=timezone.utc).timestamp() * 1000)
        half = 0 if np.ma.is_masked(duration[k]) else float(duration[k]) * 3600e3 / 2
        # The IDP's station time is the middle of its casts
        span = [int(t - half), int(t + half)] if half > 0 else [t, t + CAST_MS]
        st = {
            'id': f"{leg['id']}-{int(numbers[k]):02d}",
            'leg': leg['id'],
            'number': int(numbers[k]),
            'lat': round(float(lat[k]), 5),
            'lon': round(float(lon[k] - 360 if lon[k] > 180 else lon[k]), 5),
            'time': span[0],
            'span': span,
            'maxDepth': 0,
        }
        if not np.ma.is_masked(bottom[k]):
            st['bottomDepth'] = round(float(bottom[k]), 1)
        stations.append(st)

    depth = ds.variables['DEPTH'][rows, :]
    flags = strings('Bottle_Flag', rows)
    device = strings('Sampling_Device', rows)
    # Bottles whose depth is known and sure ("No problem reported (0)")
    usable = ~np.ma.getmaskarray(depth) & np.char.endswith(flags, '(0)')
    parameters = []
    for variable, pid, label, unit, group in IDP_PARAMETERS:
        values = ds.variables[variable][rows, :]
        qc = np.asarray(ds.variables[variable + '_qc'][rows, :])
        keep = usable & ~np.ma.getmaskarray(values) & np.isin(qc, list(IDP_GOOD_QC))
        bottles = [
            [int(s), round(float(depth[s, j]), 2), round(float(values[s, j]), 6), IDP_CASTS.get(str(device[s, j]), 1)]
            for s, j in zip(*np.nonzero(keep))
        ]
        parameters.append({
            'id': pid, 'label': label, 'unit': unit, 'group': group, 'bottles': bottles,
            'originator': idp_originators(infos, variable, sorted(set(cruises))),
        })

    meta = dict(SECTION)
    meta.update({
        'description': (
            'GEOTRACES section GA04N (MedBlack), RV Pelagia, 2013: the bottle samples of each '
            'station, from the surface to its deepest sample: leg 1 (64PE370, Lisbon → Istanbul, '
            '14 May – 5 June), leg 2 (64PE373, the Black Sea, 13–25 July), leg 3 (64PE374, '
            'Istanbul → Lisbon, 25 July – 11 August). CTD, nutrients, dissolved trace metals, '
            'iron-binding ligands, mercury and isotopes, as the GEOTRACES IDP2025 holds them.'
        ),
        'credits': IDP_CREDITS,
        'sources': [
            {'label': 'GEOTRACES IDP2025', 'url': f'https://doi.org/{IDP_DOI}'},
            {'label': 'BODC cruise summary 64PE370',
             'url': 'https://www.bodc.ac.uk/resources/inventories/cruise_inventory/report/13373/'},
            {'label': 'BODC cruise summary 64PE373',
             'url': 'https://www.bodc.ac.uk/resources/inventories/cruise_inventory/report/13374/'},
            {'label': 'BODC cruise summary 64PE374',
             'url': 'https://www.bodc.ac.uk/resources/inventories/cruise_inventory/report/13375/'},
        ],
    })
    return write_section(meta, LEGS, stations, parameters, out_dir)


# ── Leg 1 from NIOZ's bottle file + BODC's casts ──────────────────────

DMS = re.compile(
    r"(\d+)°\s*(\d+)'\s*(\d+)\"\s*([NS])\s+(\d+)°\s*(\d+)'\s*(\d+)\"\s*([EW])"
)

# The bottle file's parameters PRISM shows: column, label, unit, group,
# originator (its PARAMETERS sheet). Each lab value has a WOCE flag column
# after it; CTD values have none.
XLSX_PARAMETERS = [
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
        casts.append({'id': cells[0], 'time': int(t.timestamp() * 1000), 'lat': dms(*g[0:4]), 'lon': dms(*g[4:8])})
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


def read_bottles(path):
    """Rows of the DATA sheet as dicts; a flag column is named after the column before it."""
    import openpyxl

    wb = openpyxl.load_workbook(path, read_only=True, data_only=True)
    rows = list(wb['DATA'].iter_rows(values_only=True))
    names = []
    for h in rows[1]:
        names.append(f'{names[-1]}_F' if h == 'F' and names else str(h))
    return [dict(zip(names, r)) for r in rows[3:] if r is not None and any(v is not None for v in r)]


def number(v):
    return v if isinstance(v, (int, float)) and math.isfinite(v) else None


def convert_leg1(bottle_path, casts_path, out_dir):
    leg = LEGS[0]
    rows = read_bottles(bottle_path)
    numbers = sorted({int(r['STN']) for r in rows if r.get('STN') is not None})
    groups = group_stations(read_bodc_casts(casts_path))
    if len(groups) != len(numbers):
        sys.exit(f'{len(groups)} cast groups for {len(numbers)} stations: positions cannot be matched')
    stations = []
    index = {}
    for n, group in zip(numbers, groups):
        index[n] = len(stations)
        casts = [c['time'] for c in group]
        stations.append({
            'id': f"{leg['id']}-{n:02d}",
            'leg': leg['id'],
            'number': n,
            'lat': round(float(np.mean([c['lat'] for c in group])), 5),
            'lon': round(float(np.mean([c['lon'] for c in group])), 5),
            'time': casts[0],
            # First cast to 3 h after the last one started
            'span': [casts[0], casts[-1] + CAST_MS],
            'casts': casts,
            'maxDepth': 0,
        })
    parameters = []
    for col, label, unit, group, originator in XLSX_PARAMETERS:
        bottles = []
        for r in rows:
            value, depth = number(r.get(col)), number(r.get('Depth'))
            if r.get('CAST_F') == BOTTLE_NOT_TRIPPED or value is None or depth is None:
                continue
            if f'{col}_F' in r and r[f'{col}_F'] not in GOOD_FLAGS:
                continue
            bottles.append([index[int(r['STN'])], round(depth, 2), round(value, 5), CAST_CODES.get(r.get('CAST'), 1)])
        parameters.append({'id': col, 'label': label, 'unit': unit, 'group': group, 'bottles': bottles,
                           'originator': originator})
    meta = dict(SECTION)
    meta.update({
        'description': (
            'GEOTRACES section GA04N (MedBlack), RV Pelagia, 2013, leg 1 (cruise 64PE370, Lisbon → '
            'Istanbul, 14 May – 5 June 2013): 37 full-depth stations, CTD and nutrients (processed '
            'and calibrated bottle file, NIOZ, version 22 Dec 2013).'
        ),
        'credits': (
            'Data: NIOZ Royal Netherlands Institute for Sea Research, GEOTRACES GA04N (chief '
            'scientist M. J. A. Rijkenberg): CTD H. van Aken, S. Ober; nutrients J. van Ooijen. '
            'Cast positions and times: British Oceanographic Data Centre (BODC), cruise PE370.'
        ),
        'sources': [
            {'label': 'BODC cruise summary 64PE370',
             'url': 'https://www.bodc.ac.uk/resources/inventories/cruise_inventory/report/13373/'},
        ],
    })
    return write_section(meta, [leg], stations, parameters, out_dir)


def main():
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument('--idp', help='GEOTRACES IDP seawater discrete samples (NetCDF)')
    p.add_argument('--bottle', help="NIOZ's bottle file (leg 1, 64PE370)")
    p.add_argument('--casts', help="BODC's cruise summary page of the same cruise (saved HTML)")
    p.add_argument('--out', default='data/GEOTRACES/GA04N')
    p.add_argument('--bundle', default='data/bundles/geotraces.json', help='the bundle file listing its stations')
    a = p.parse_args()
    os.makedirs(a.out, exist_ok=True)
    if a.idp:
        section = convert_idp(a.idp, a.out)
    elif a.bottle and a.casts:
        section = convert_leg1(a.bottle, a.casts, a.out)
    else:
        p.error('give --idp, or --bottle and --casts')
    if a.bundle:
        write_bundle(section, a.out, a.bundle)


if __name__ == '__main__':
    main()
