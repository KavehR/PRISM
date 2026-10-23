#!/usr/bin/env python3
"""
projection_tables.py — Write the coordinate systems PRISM knows by number
(src/data/crsTable.js) and the points its tests check them on
(tests/fixtures/projections/points.json), from PROJ's database (pyproj).

crsTable.js (read by src/data/projections.js):
  EPSG        the proj4js definition of each system below, by EPSG number
  ESRI        ESRI's name of each (as a .prj names it) → its number
  SHIFTS      a legacy datum's shift to WGS 84 (proj4js towgs84, position
              vector), by datum name: of PROJ's Helmert transformations for
              it, the one whose area of use is the widest
  WGS84_LIKE  datum names placed as WGS 84 (within about 2 m of it)
  The UTM zones of WGS 84, ETRS89, ED50 and NAD83 are computed by
  projections.js, not listed; this script checks a zone of each.

points.json: per system, its ESRI and GDAL WKT1 texts and a point at the
centre of its area of use, in longitude/latitude (WGS 84) and in the system,
by PROJ with the table's definition; `bestOff` is how far PROJ's own pick of
a datum shift there lands from the table's (metres; information only).

Usage: python -X utf8 tools/projection_tables.py
"""
import json
import math
import re
import sys
import warnings
from pathlib import Path

import pyproj
from pyproj import CRS, Transformer
from pyproj.transformer import TransformerGroup

warnings.simplefilter('ignore')  # PROJ warns that a proj string loses information

ROOT = Path(__file__).resolve().parent.parent
TABLE = ROOT / 'src/data/crsTable.js'
POINTS = ROOT / 'tests/fixtures/projections/points.json'

# Systems listed by number (UTM zone families excepted)
CODES = [
    # World
    4326, 3857, 3395, 4087, 32662, 3832, 8857, 6933,
    # Polar
    3413, 3031, 3976, 3995, 3996, 32661, 32761, 5041, 5042, 3571, 3572, 3573, 3574, 3575,
    3576, 6931, 6932,
    # Europe
    4258, 3035, 3034, 4230,
    # France
    4171, 2154, 3942, 3943, 3944, 3945, 3946, 3947, 3948, 3949, 3950,
    27561, 27562, 27563, 27564, 27571, 27572, 27573, 27574, 4275,
    # Iberia
    3763,
    # Italy
    4265, 3003, 3004, 6706, 6707, 6708, 6709, 6875, 4670, 3064, 3065,
    # Greece, Turkey, Cyprus, Israel, Egypt
    4121, 2100, 5252, 5253, 5254, 5255, 5256, 5257, 5258, 5259, 2319, 2320, 2321, 2322, 2323, 2324, 2325,
    6311, 6312, 4141, 2039, 4229, 22991, 22992, 22993, 22994,
    # Maghreb
    4223, 22391, 22392, 22332, 4307, 30791, 30792, 30731, 30732, 4261, 26191, 26192,
    # Balkans, Black Sea
    4761, 3765, 4765, 3794, 4179, 3844,
    # British Isles, Benelux, Germany, Alps, Nordic, Poland
    4277, 27700, 2157, 29902, 29903, 4299, 4289, 28992, 4313, 31370, 3812,
    4314, 31466, 31467, 31468, 31469, 4149, 21781, 2056, 4312, 31287, 3006, 3067, 2180,
    # North America, Oceania, South America
    4269, 4267, 5070, 3338, 3978, 4283, 7844, 3577, 3112, 2193, 4167, 4674,
]
# Left out: 9311 (proj4js's ellipsoidal equal-area inverse throws on it), 3411/3412 (Hughes 1980: no shift),
# 4807 (NTF Paris in grads), 6991 (a grid shift only)

# Texts read by proj4js, not by number, with what they must give (EXTRA in points.json):
# Mascle's .prj (data/Mascle, not in git): WGS 84 Mercator, standard parallel 0 and 34, each with a point
# of its shapefile (mud_volcanoes: Captain Arutyunov, published 35°39.7'N 7°20.0'W; Brines: Bannock basin)
MASCLE_SP0 = (
    'PROJCS["WGS_1984_Mercator",GEOGCS["GCS_WGS_1984",DATUM["D_WGS_1984",SPHEROID["WGS_1984",6378137.0,'
    '298.257223563]],PRIMEM["Greenwich",0.0],UNIT["Degree",0.0174532925199433]],PROJECTION["Mercator"],'
    'PARAMETER["False_Easting",0.0],PARAMETER["False_Northing",0.0],PARAMETER["Central_Meridian",0.0],'
    'PARAMETER["Standard_Parallel_1",0.0],UNIT["Meter",1.0]]'
)
MASCLE_SP34 = MASCLE_SP0.replace('PARAMETER["Standard_Parallel_1",0.0]', 'PARAMETER["Standard_Parallel_1",34.0]')
EXTRA_XY = [
    ('Mascle mud_volcanoes.prj: Captain Arutyunov', MASCLE_SP0, -813504.831485339, 4228662.220026143),
    ('Mascle Brines.prj: Bannock', MASCLE_SP34, 1848436.9990162142, 3355965.4070368744),
]


def extra_texts():
    """(label, text, lon, lat) of forms only proj4js reads, and what PROJ reads them as"""
    north = wkt(CRS.from_epsg(3413), 'WKT1_ESRI').replace('NSIDC_Sea_Ice_Polar_Stereographic_North', 'North_Stereo_70')
    merc2sp = wkt(CRS.from_epsg(3994), 'WKT1_GDAL')
    ed50 = re.sub(r',AUTHORITY\["EPSG","23031"\]\]$', ']', wkt(CRS.from_epsg(23031), 'WKT1_GDAL'))
    ed50 = ed50.replace('"ED50 / UTM zone 31N"', '"ED50 zone 31"')
    return [
        ('ESRI north polar stereographic, a name not in the table', north, -45.0, 75.0, CRS.from_epsg(3413)),
        ('OGC Mercator_2SP (EPSG:3994 without its number read)', merc2sp, 150.0, -41.0, CRS.from_epsg(3994)),
        ('GDAL ED50 / UTM 31N without its number: the table shift', ed50, 2.17, 41.38, None),
    ]

# Datums placed as WGS 84: the datums of these geographic systems
WGS84_LIKE_CODES = [4326, 4258, 4269, 4283, 7844, 4171, 4619, 6706, 4670, 4761, 5252, 4167, 4674, 4765,
                    4612, 6668, 4490, 4617, 6318, 4152, 4173]

# The UTM zone families projections.js computes: a zone of each to check
UTM_SAMPLES = [32632, 32733, 25831, 23031, 26915]

WGS84 = CRS.from_epsg(4326)


def norm(name):
    return re.sub(r'[^a-z0-9]', '', (name or '').lower())


# A datum "not specified (based on <ellipsoid>)": no shift is known or meant
UNSPECIFIED = ('notspecified', 'unspecified', 'unknown')
# Realizations of ETRS89 and ITRF (ETRF2000-PL, EUREF89 …): within about a metre of WGS 84
# (projections.js applies the same rule)
FRAMES = re.compile(r'etrf|etrs|itrf|euref')


def unspecified(names):
    return any(n.startswith(UNSPECIFIED) or FRAMES.search(n) for n in names)


def wkt(crs, flavour):
    """The system as a WKT text of that flavour, '' when it has none (a method WKT1 lacks)"""
    try:
        return crs.to_wkt(flavour) or ''
    except pyproj.exceptions.CRSError:
        return ''


def datum_names(crs):
    """The datum's name in WKT2, GDAL WKT1 and ESRI WKT1 texts"""
    names = {crs.datum.name if crs.datum else ''}
    for flavour in ('WKT1_GDAL', 'WKT1_ESRI'):
        m = re.search(r'DATUM\["([^"]+)"', wkt(crs, flavour))
        if m:
            names.add(m.group(1))
    return {norm(n) for n in names if n}


def helmert(definition):
    """towgs84 (position vector) of a pipeline's one Helmert step, or None"""
    # PROJ writes pipelines as "proj=pipeline step proj=… step inv proj=…"
    steps = [s.split() for s in re.split(r'\bstep\b', definition) if 'proj=helmert' in s]
    if len(steps) != 1 or 'gridshift' in definition or 'nadgrids' in definition:
        return None
    step = steps[0]
    if 'inv' in step:
        return None
    p = dict(t.split('=', 1) for t in step if '=' in t)
    vals = [float(p.get(k, 0)) for k in ('x', 'y', 'z', 'rx', 'ry', 'rz', 's')]
    if p.get('convention') == 'coordinate_frame':
        vals[3:6] = [-v for v in vals[3:6]]
    return vals


def widest_shift(geo):
    """(towgs84, description) of the widest-area Helmert from a geographic system to WGS 84"""
    best = None
    for t in TransformerGroup(geo, WGS84, always_xy=True).transformers:
        vals = helmert(t.definition)
        if vals is None:
            continue
        a = t.area_of_use
        size = (a.east - a.west) * (a.north - a.south) if a else 0
        key = (size, -(t.accuracy if t.accuracy and t.accuracy > 0 else 99))
        if best is None or key > best[0]:
            best = (key, vals, t.description, t)
    return (best[1], best[2], best[3]) if best else (None, None, None)


def fmt(v):
    return f'{v:.10g}'


def centre(crs):
    a = crs.area_of_use
    east = a.east if a.east >= a.west else a.east + 360
    lon = (a.west + east) / 2
    return (lon - 360 if lon > 180 else lon), (a.south + a.north) / 2


def bare_proj4(crs):
    """The system's proj string without a datum shift (+nadgrids=@null, "none", kept)"""
    text = re.sub(r'\s*\+type=crs', '', crs.to_proj4()).strip()
    return re.sub(r'\s*\+(towgs84=\S+|nadgrids=(?!@null\b)\S+)', '', text)


def proj4_of(crs, shifts, like):
    text = bare_proj4(crs)
    names = datum_names(crs)
    if names & like:
        return text, None
    for n in names:
        if n in shifts:
            return f'{text} +towgs84={",".join(fmt(v) for v in shifts[n]["towgs84"])}', n
    raise SystemExit(f'EPSG:{crs.to_epsg()} {crs.name}: datum {crs.datum.name} neither WGS 84-like nor shifted')


def main():
    like = set()
    for code in WGS84_LIKE_CODES:
        like |= datum_names(CRS.from_epsg(code))

    # Shifts of the legacy datums the listed systems use
    shifts = {}
    for code in CODES + UTM_SAMPLES:
        geo = CRS.from_epsg(code).geodetic_crs
        names = datum_names(geo)
        if unspecified(names):
            like |= names
        if names & like or any(n in shifts for n in names):
            continue
        vals, description, t = widest_shift(geo)
        if vals is None:
            raise SystemExit(f'{geo.name}: no Helmert shift to WGS 84 in PROJ')
        # The table's shift must reproduce PROJ's own transformation, each side fed the point in its
        # own terms: a proj string counts degrees from its prime meridian, the EPSG system its own units
        lon, lat = centre(geo)
        pm = geo.prime_meridian
        pm_deg = math.degrees(pm.longitude * pm.unit_conversion_factor)
        per_unit = math.radians(1) / geo.axis_info[0].unit_conversion_factor
        mine = CRS.from_proj4(f'{bare_proj4(geo)} +towgs84={",".join(map(fmt, vals))}')
        x1, y1 = Transformer.from_crs(mine, WGS84, always_xy=True).transform(lon - pm_deg, lat)
        x2, y2 = t.transform((lon - pm_deg) * per_unit, lat * per_unit)
        off = metres(x1, y1, x2, y2)
        if off > 0.01:
            raise SystemExit(f'{geo.datum.name}: table shift {off:.3f} m from PROJ ({description})')
        entry = {'towgs84': vals, 'from': description.replace('axis order change (2D) + ', '').replace(
            ' + axis order change (2D)', ''), 'datum': geo.datum.name}
        for n in names:
            shifts[n] = entry

    epsg, names, esri, points = {}, {}, {}, []
    for code in CODES + UTM_SAMPLES:
        crs = CRS.from_epsg(code)
        definition, _ = proj4_of(crs, shifts, like)
        mine = CRS.from_proj4(definition)
        esri_wkt = wkt(crs, 'WKT1_ESRI')
        m = re.match(r'(PROJCS|GEOGCS)\["([^"]+)"', esri_wkt)
        if code not in UTM_SAMPLES:
            epsg[code] = definition
            names[code] = crs.name
            if m:
                esri[m.group(2)] = code
        lon, lat = centre(crs)
        x, y = Transformer.from_crs(WGS84, mine, always_xy=True).transform(lon, lat)
        bx, by = Transformer.from_crs(WGS84, crs, always_xy=True).transform(lon, lat)
        points.append({
            'code': code, 'name': crs.name, 'esri': m.group(2) if m else None, 'definition': definition,
            'wktEsri': esri_wkt, 'wktGdal': wkt(crs, 'WKT1_GDAL'), 'lon': lon, 'lat': lat, 'x': x, 'y': y,
            'geographic': crs.is_geographic, 'bestOff': round(math.hypot(x - bx, y - by), 3)
            if not crs.is_geographic else round(metres(x, y, bx, by), 3),
        })

    # Texts only proj4js reads: points of Mascle's files placed by PROJ; others projected by PROJ
    extra = []
    for label, text, x, y in EXTRA_XY:
        lon, lat = Transformer.from_crs(CRS.from_wkt(text), WGS84, always_xy=True).transform(x, y)
        extra.append({'label': label, 'text': text, 'lon': lon, 'lat': lat, 'x': x, 'y': y})
    for label, text, lon, lat, ref in extra_texts():
        if 'TOWGS84' in text:
            raise SystemExit(f'{label}: the text gives its own shift')
        ref = ref or CRS.from_proj4(proj4_of(CRS.from_epsg(23031), shifts, like)[0])
        x, y = Transformer.from_crs(WGS84, ref, always_xy=True).transform(lon, lat)
        extra.append({'label': label, 'text': text, 'lon': lon, 'lat': lat, 'x': x, 'y': y})

    write_table(epsg, names, esri, shifts, like)
    POINTS.parent.mkdir(parents=True, exist_ok=True)
    POINTS.write_text(json.dumps({'pyproj': pyproj.__version__, 'proj': pyproj.proj_version_str,
                                  'points': points, 'extra': extra}, indent=1) + '\n', encoding='utf-8', newline='\n')
    print(f'{len(epsg)} systems, {len(esri)} ESRI names, {len({id(v) for v in shifts.values()})} shifts,'
          f' {len(like)} WGS 84-like names; {len(points)} points + {len(extra)} texts (PROJ {pyproj.proj_version_str})')
    for e in extra[:2]:
        print(f"  {e['label']}: {e['lat']:.4f}N {e['lon']:.4f}E")


def metres(lon1, lat1, lon2, lat2):
    k = math.cos(math.radians((lat1 + lat2) / 2))
    return math.hypot((lon1 - lon2) * k, lat1 - lat2) * 111320


def write_table(epsg, names, esri, shifts, like):
    quoted = lambda text: "'" + text.replace('\\', '\\\\').replace("'", "\\'") + "'"
    out = [
        '/**',
        ' * crsTable.js - Coordinate systems PRISM knows by number, written by',
        ' * tools/projection_tables.py from PROJ ' + pyproj.proj_version_str + ' (pyproj ' + pyproj.__version__ + '): do not edit.',
        ' * EPSG: proj4js definitions by EPSG number; NAMES: their names in PROJ;',
        ' * ESRI: ESRI names → numbers;',
        ' * SHIFTS: legacy datums → towgs84 (the widest-area Helmert shift to WGS 84',
        ' * in PROJ); WGS84_LIKE: datum names placed as WGS 84. Datum names are lower',
        ' * case letters and digits only (projections.js reduces a text\'s the same way).',
        ' *',
        ' * @license MIT',
        ' */',
        '',
        'export const EPSG = Object.freeze({',
    ]
    out += [f"    {code}: '{definition}'," for code, definition in sorted(epsg.items())]
    out += ['});', '', 'export const NAMES = Object.freeze({']
    out += [f'    {code}: {quoted(name)},' for code, name in sorted(names.items())]
    out += ['});', '', 'export const ESRI = Object.freeze({']
    out += [f"    '{name}': {code}," for name, code in sorted(esri.items()) if "'" not in name]
    out += ['});', '', 'export const SHIFTS = Object.freeze({']
    for name, entry in sorted(shifts.items()):
        out.append(f"    {name}: '{','.join(fmt(v) for v in entry['towgs84'])}', // {entry['from']}")
    out += ['});', '', 'export const WGS84_LIKE = new Set([']
    out += [f"    '{name}'," for name in sorted(like)]
    out += [']);', '']
    TABLE.write_text('\n'.join(out), encoding='utf-8', newline='\n')


if __name__ == '__main__':
    sys.exit(main())
