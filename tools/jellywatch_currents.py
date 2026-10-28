#!/usr/bin/env python3
"""
jellywatch_currents.py - The currents that moved the JellyWatch simulation's
jellyfish (C. Barrier, Universite de Corse, SPE UMR 6134), for PRISM's
Timeline > Currents: the daily mean currents of the Copernicus Mediterranean
reanalysis that forced the runs (MEDSEA_MULTIYEAR_PHY_006_004,
cmems_mod_med_phy-cur_my_4.2km_P1D-m, version 202511), at 5.5 m (the model
level the jellyfish sit at by night), averaged over 8 x 8 model cells (1/3
degree), for each release period: the 15th of January, April, July and
October 2013-2020 at 00:00 and the 90 days after.

Reads Copernicus Marine's public ARCO Zarr store (no sign-in) and writes, per
period, a PRISM currents grid file (format 'currents', VectorFieldLayer.js):

    <out>/currents_<year>_<season>.json   metadata
    <out>/currents_<year>_<season>.bin    Float32: speed (m/s), 91 days x 47 x 127
                                          (rows south to north), then direction
                                          (compass degrees, toward), same layout

An arrow is kept where the centre of its 8 x 8 cells is sea; it averages the
sea cells. A period already written is kept (--force writes it again); what
every period shares is written last: the speeds' range (speed.range: min,
max) and their 95th percentile (speed.scale), up to which PRISM colours the
arrows (red from there on, as the MEDSEA currents).

Usage:
    python tools/jellywatch_currents.py [--out data/JellyWatch/currents] [--force]

Requires:
    pip install numpy numcodecs
"""

import argparse
import json
import os
import sys
import time
import urllib.request
import warnings
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone

import numcodecs
import numpy as np

PRODUCT = 'MEDSEA_MULTIYEAR_PHY_006_004'
DATASET = 'cmems_mod_med_phy-cur_my_4.2km_P1D-m'
VERSION = '202511'
DOI = '10.48670/mds-00375'
STORE = (
    'https://s3.waw3-1.cloudferro.com/mdl-arco-time-035/arco/'
    f'{PRODUCT}/{DATASET}_{VERSION}/timeChunked.zarr'
)
DEPTH_M = 5.46  # the jellyfish's night depth (4.6-5.3 m in her runs)
BLOCK = 8  # model cells averaged per arrow, each way: 1/24 degree -> 1/3 degree
DAYS = 91  # the release day and the 90 after: a run's hourly records lie between
YEARS = range(2013, 2021)
SEASONS = {'winter': 1, 'spring': 4, 'summer': 7, 'autumn': 10}
NO_DATA = -9999.0
WORKERS = 8  # chunks read at once


def fetch(url, tries=5):
    """Bytes at url, retried with growing pauses."""
    for attempt in range(tries):
        try:
            with urllib.request.urlopen(url, timeout=120) as res:
                return res.read()
        except Exception:
            if attempt == tries - 1:
                raise
            time.sleep(2**attempt)


class Array:
    """One array of the store: its header, and its chunks decoded."""

    def __init__(self, name):
        self.name = name
        self.meta = json.loads(fetch(f'{STORE}/{name}/.zarray'))
        self.attrs = json.loads(fetch(f'{STORE}/{name}/.zattrs'))
        self.codec = numcodecs.get_codec(self.meta['compressor'])

    def chunk(self, *index):
        raw = fetch(f'{STORE}/{self.name}/{".".join(map(str, index))}')
        values = np.frombuffer(self.codec.decode(raw), dtype=self.meta['dtype'])
        return values.reshape(self.meta['chunks'])

    def whole(self):
        """A 1-D coordinate, all its chunks"""
        n, size = self.meta['shape'][0], self.meta['chunks'][0]
        return np.concatenate([self.chunk(i) for i in range((n + size - 1) // size)])[:n]


def day_indices(times):
    """date -> time index of the store's daily means (each stamped 00:00)"""
    unit, _, origin = times.attrs['units'].partition(' since ')
    start = datetime.fromisoformat(origin.strip()[:19]).replace(tzinfo=timezone.utc)
    seconds = {'seconds': 1, 'minutes': 60, 'hours': 3600, 'days': 86400}[unit.strip()]
    out = {}
    for i, v in enumerate(times.whole()):
        t = start + timedelta(seconds=int(v) * seconds)
        if t.hour or t.minute:
            raise SystemExit(f'Time {t} is not at 00:00: not the daily means this script expects')
        out[t.date()] = i
    return out


def blocks(field):
    """Mean of the sea cells of each 8 x 8 block whose centre is sea; NaN elsewhere"""
    rows = (field.shape[0] // BLOCK) * BLOCK
    cols = (field.shape[1] // BLOCK) * BLOCK
    b = field[:rows, :cols].reshape(rows // BLOCK, BLOCK, cols // BLOCK, BLOCK)
    centre = np.isfinite(b[:, BLOCK // 2 - 1 : BLOCK // 2 + 1, :, BLOCK // 2 - 1 : BLOCK // 2 + 1]).any(axis=(1, 3))
    with warnings.catch_warnings():
        warnings.simplefilter('ignore', RuntimeWarning)  # all-land blocks: mean of nothing
        mean = np.nanmean(b, axis=(1, 3))
    mean[~centre] = np.nan
    return mean


def period_fields(arrays, level, index, first):
    """The period's daily u and v block means, [DAYS, rows, cols] each"""
    days = [index[(first + timedelta(days=k)).date()] for k in range(DAYS)]
    tsize = arrays['uo'].meta['chunks'][0]
    wanted = sorted({d // tsize for d in days})
    jobs = [(name, c) for name in ('uo', 'vo') for c in wanted]
    with ThreadPoolExecutor(WORKERS) as pool:
        chunks = dict(zip(jobs, pool.map(lambda job: arrays[job[0]].chunk(job[1], level, 0, 0), jobs)))
    out = {}
    for name in ('uo', 'vo'):
        fill = arrays[name].meta['fill_value']
        means = []
        for d in days:
            field = chunks[(name, d // tsize)][d % tsize, 0].astype(np.float64)
            field[~(np.abs(field) < 1e10) | (field == fill)] = np.nan
            means.append(blocks(field))
        out[name] = np.stack(means)
    return out['uo'], out['vo']


def main():
    ap = argparse.ArgumentParser(description=__doc__.split('\n\n')[0])
    ap.add_argument('--out', default='data/JellyWatch/currents')
    ap.add_argument('--force', action='store_true', help='write periods already written again')
    args = ap.parse_args()
    os.makedirs(args.out, exist_ok=True)

    arrays = {name: Array(name) for name in ('uo', 'vo')}
    elevation = Array('elevation').whole()
    level = int(np.argmin(np.abs(elevation + DEPTH_M)))
    lat = Array('latitude').whole().astype(np.float64)
    lon = Array('longitude').whole().astype(np.float64)
    index = day_indices(Array('time'))
    n_lat, n_lon = len(lat) // BLOCK, len(lon) // BLOCK
    dlat, dlon = lat[1] - lat[0], lon[1] - lon[0]
    centre = (BLOCK - 1) / 2
    bounds = {
        'west': round(lon[0] + centre * dlon, 6),
        'east': round(lon[0] + ((n_lon - 1) * BLOCK + centre) * dlon, 6),
        'south': round(lat[0] + centre * dlat, 6),
        'north': round(lat[0] + ((n_lat - 1) * BLOCK + centre) * dlat, 6),
    }
    print(f'Level {level}: {-elevation[level]:.2f} m; arrows {n_lon} x {n_lat}; {bounds}', flush=True)

    written = []
    for year in YEARS:
        for season, month in SEASONS.items():
            base = os.path.join(args.out, f'currents_{year}_{season}')
            written.append(base)
            if os.path.exists(base + '.bin') and os.path.exists(base + '.json') and not args.force:
                print(f'{year} {season}: kept', flush=True)
                continue
            started = time.time()
            first = datetime(year, month, 15, tzinfo=timezone.utc)
            u, v = period_fields(arrays, level, index, first)
            speed = np.hypot(u, v)
            direction = np.degrees(np.arctan2(u, v)) % 360
            sea = np.isfinite(speed)
            speed[~sea] = NO_DATA
            direction[~sea] = NO_DATA
            np.concatenate([speed.ravel(), direction.ravel()]).astype('<f4').tofile(base + '.bin')
            valid = speed[sea]
            last = first + timedelta(days=DAYS - 1)
            meta = {
                'grid': {'nLon': n_lon, 'nLat': n_lat, 'nDepth': 1},
                'time': {
                    'steps': DAYS,
                    'first': first.strftime('%Y%m%dT%H%M%SZ'),
                    'last': last.strftime('%Y%m%dT%H%M%SZ'),
                    'intervalSeconds': 86400,
                },
                'bounds': bounds,
                'speed': {
                    'min': round(float(valid.min()), 6),
                    'max': round(float(valid.max()), 6),
                    'p95': round(float(np.percentile(valid, 95)), 4),
                    'unit': 'm/s',
                },
                'depth': round(float(-elevation[level]), 2),
                'noDataValue': NO_DATA,
                'layout': 'surface',
                'product': PRODUCT,
                'subProduct': DATASET,
                'version': VERSION,
                'doi': DOI,
                'averaged': f'{BLOCK} x {BLOCK} model cells (1/3 degree), their sea cells',
                'nativeGrid': {'lon': len(lon), 'lat': len(lat)},
            }
            with open(base + '.json', 'w', encoding='utf-8', newline='\n') as f:
                json.dump(meta, f, indent=2)
            arrows = int(sea[0].sum())
            print(f'{year} {season}: {arrows} arrows, p95 {meta["speed"]["p95"]} m/s ({time.time() - started:.0f} s)', flush=True)

    # One range and scale for every period: arrows and colours compare across years and seasons
    speeds = []
    for base in written:
        values = np.fromfile(base + '.bin', dtype='<f4')
        speeds.append(values[: values.size // 2][values[: values.size // 2] > NO_DATA + 1])
    every = np.concatenate(speeds)
    span = [round(float(every.min()), 6), round(float(every.max()), 6)]
    scale = round(float(np.percentile(every, 95)), 2)
    for base in written:
        with open(base + '.json', encoding='utf-8') as f:
            meta = json.load(f)
        meta['speed']['range'] = span
        meta['speed']['scale'] = scale
        with open(base + '.json', 'w', encoding='utf-8', newline='\n') as f:
            json.dump(meta, f, indent=2)
    print(f'Speeds, every period: {span[0]} - {span[1]} m/s; 95th percentile {scale} m/s', flush=True)


if __name__ == '__main__':
    sys.exit(main())
