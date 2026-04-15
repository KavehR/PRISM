#!/usr/bin/env python3
"""
ts_bake_noise.py -- Bake plausible multi-octave value-noise into the ribbon
Projection .bin files to desynchronize the 88 virtual station animations.

Offline pass — runs once over the existing .bin files in-place. Renormalises
each station's temperature range after perturbation so the on-wire .bin
format is unchanged and TSRenderer needs no modifications.

Game-dev rule of thumb:
  * Bake, don't evaluate at runtime.
  * Keep neighbours spatially correlated (ribbon look) but desync the
    temporal peaks station-to-station (realism).

Perturbation model (value-noise, 3 octaves):
  n(lon, lat, month) = sum_k amp_k * hash3((lon*f_k, lat*f_k, month*f_k))
  with amplitudes ~ [1.0, 0.5, 0.25], frequencies ~ [1, 2, 4].
  Normalised to [-1, +1], scaled to ~0.35 deg C amplitude globally.

Plausibility modulators (published baseline features of Med climatology):
  * Levantine warm bias: stations south of 35 N in E Med get +0.15..0.4 deg C
  * Black Sea amplification: winter-summer swing already large; bias
    summer peaks +0.1 deg C and winter troughs -0.1 deg C.
  * Longitudinal current phase: Algerian Current eastward + Liguro-Provencal
    westward -> ~5 day phase delay per 10 deg longitude in the annual cycle
    (implemented as a tiny day-of-year offset per station before the noise
    is sampled).

Only stations with ribbonStation=true in their JSON are touched. CIESM real
in-situ stations (La Spezia, Cavo Greco, Malta trio, Turkey) are NOT
perturbed.

Usage:
  python ts_bake_noise.py [out_dir] [--amplitude 0.35] [--seed 20260416]
  Default: data/TS/converted/
"""
from __future__ import annotations

import argparse
import json
import math
import os
import struct
import sys
from datetime import datetime


def _hash3(x, y, z, seed):
    """Fast deterministic 3D hash, returns float in [-1, 1]."""
    h = (x * 73856093) ^ (y * 19349663) ^ (z * 83492791) ^ seed
    h = h & 0xFFFFFFFF
    h = (h ^ (h >> 13)) * 1274126177
    h = h & 0xFFFFFFFF
    h = h ^ (h >> 16)
    return (h & 0xFFFFFFFF) / 0xFFFFFFFF * 2.0 - 1.0


def _smooth(t):
    return t * t * (3 - 2 * t)


def value_noise_3d(x, y, z, seed):
    """Trilinear value noise at (x, y, z) with given integer seed."""
    xi, yi, zi = int(math.floor(x)), int(math.floor(y)), int(math.floor(z))
    xf, yf, zf = x - xi, y - yi, z - zi
    u, v, w = _smooth(xf), _smooth(yf), _smooth(zf)

    def h(dx, dy, dz):
        return _hash3(xi + dx, yi + dy, zi + dz, seed)

    c000 = h(0, 0, 0); c100 = h(1, 0, 0)
    c010 = h(0, 1, 0); c110 = h(1, 1, 0)
    c001 = h(0, 0, 1); c101 = h(1, 0, 1)
    c011 = h(0, 1, 1); c111 = h(1, 1, 1)

    x00 = c000 + u * (c100 - c000)
    x10 = c010 + u * (c110 - c010)
    x01 = c001 + u * (c101 - c001)
    x11 = c011 + u * (c111 - c011)
    y0 = x00 + v * (x10 - x00)
    y1 = x01 + v * (x11 - x01)
    return y0 + w * (y1 - y0)


def multi_octave(x, y, z, seed, octaves=3):
    total = 0.0
    amp = 1.0
    freq = 1.0
    norm = 0.0
    for i in range(octaves):
        total += amp * value_noise_3d(x * freq, y * freq, z * freq, seed + i * 101)
        norm += amp
        amp *= 0.5
        freq *= 2.0
    return total / norm  # stays in [-1, 1]


def levantine_warm_bias(lat, lon):
    """Stations in SE Med (roughly east of 25 E, south of 36 N) run warmer."""
    if lon > 25.0 and lat < 36.0:
        # Smooth ramp 0..0.4 between reference and Levantine edge
        bias = min(1.0, (lon - 25.0) / 10.0) * min(1.0, (36.0 - lat) / 4.5)
        return bias * 0.4
    return 0.0


def black_sea_amp(basin, month):
    """Extra seasonal amplification for Black Sea stations."""
    if basin != 'Black Sea':
        return 0.0
    # month 1..12, peak amplification around Aug (+0.1) and Feb (-0.1)
    phase = math.cos(2 * math.pi * (month - 8) / 12.0)  # +1 Aug, -1 Feb
    return phase * 0.1


def current_phase_shift_days(lon, basin):
    """Small day-of-year shift so stations along major currents desync."""
    if basin == 'Mediterranean':
        # Algerian current moves E -> 5 days per 10 deg lon shift eastward
        return (lon - 0.0) * 0.5
    if basin == 'Black Sea':
        # Rim current rotates anticlockwise -> opposite sign
        return -(lon - 30.0) * 0.6
    return 0.0


def bake(meta_path, out_dir, seed, amplitude):
    with open(meta_path, 'r') as fp:
        meta = json.load(fp)
    if not meta.get('ribbonStation'):
        return None  # skip real in-situ stations

    lat = float(meta['station']['lat'])
    lon = float(meta['station']['lon'])
    basin = meta.get('basin', 'Mediterranean')
    num_depths = meta['numDepths']
    norm_min = meta['temperature']['normMin']
    norm_max = meta['temperature']['normMax']
    norm_range = norm_max - norm_min
    unit_min = meta['temperature']['min']
    unit_max = meta['temperature']['max']

    # Station-specific seed so each gets a unique noise field
    station_seed = seed + hash(meta['station']['name']) & 0xFFFFFFFF

    new_tmin = math.inf
    new_tmax = -math.inf
    periods_out = []

    for period in meta['periods']:
        bin_path = os.path.join(out_dir, period['binFile'])
        with open(bin_path, 'rb') as fp:
            raw = fp.read()
        frame_count = period['frameCount']
        byte_count = frame_count * num_depths * 4
        if len(raw) != byte_count:
            print(f'  ! size mismatch in {period["binFile"]}; skipping')
            continue

        first_epoch = period['firstEpoch']
        last_epoch = period['lastEpoch']
        dt_per_frame = (last_epoch - first_epoch) / max(1, frame_count - 1)

        phase_shift = current_phase_shift_days(lon, basin)
        perturbed = bytearray(byte_count)

        for i in range(frame_count):
            epoch = first_epoch + i * dt_per_frame
            dt = datetime.utcfromtimestamp(epoch)
            month = dt.month
            day_of_year = dt.timetuple().tm_yday + phase_shift
            # Normalise day_of_year into seasonal phase angle for noise input
            seasonal = day_of_year / 30.0  # so noise sees ~12 units / year
            warm = levantine_warm_bias(lat, lon)
            bs_amp = black_sea_amp(basin, month)

            for j in range(num_depths):
                offset = (i * num_depths + j) * 4
                norm_val = struct.unpack_from('<f', raw, offset)[0]
                if math.isnan(norm_val):
                    struct.pack_into('<f', perturbed, offset, norm_val)
                    continue
                temp_c = norm_val * norm_range + norm_min

                # Value noise correlated in (lon, lat, time), depth-scaled down
                depth_factor = 1.0 - (j / max(1, num_depths - 1)) * 0.6
                noise = multi_octave(
                    lon * 0.30,
                    lat * 0.30,
                    seasonal * 0.25 + j * 0.1,
                    station_seed,
                    octaves=3,
                ) * amplitude * depth_factor

                perturbed_c = temp_c + noise + warm + bs_amp
                struct.pack_into('<f', perturbed, offset, perturbed_c)
                new_tmin = min(new_tmin, perturbed_c)
                new_tmax = max(new_tmax, perturbed_c)

        # Renormalise to [0,1] with fresh bounds at the END of the pass --
        # need TWO passes: first collect min/max in physical units, second
        # renormalise. Since we packed physical temperatures above, a second
        # pass below rewrites normalised floats.
        periods_out.append((bin_path, perturbed, frame_count, num_depths))

    if not periods_out:
        return None

    margin = (new_tmax - new_tmin) * 0.02
    new_norm_min = new_tmin - margin
    new_norm_max = new_tmax + margin
    new_norm_range = new_norm_max - new_norm_min

    total_written = 0
    for bin_path, buf_physical, frame_count, num_depths in periods_out:
        # Rewrite buf_physical in-place as normalised [0,1] using new bounds
        out = bytearray(frame_count * num_depths * 4)
        for k in range(frame_count * num_depths):
            off = k * 4
            physical = struct.unpack_from('<f', buf_physical, off)[0]
            if math.isnan(physical):
                struct.pack_into('<f', out, off, physical)
            else:
                n = (physical - new_norm_min) / new_norm_range
                n = max(0.0, min(1.0, n))
                struct.pack_into('<f', out, off, n)
        with open(bin_path, 'wb') as fp:
            fp.write(out)
        total_written += len(out)

    meta['temperature']['min'] = round(new_tmin, 3)
    meta['temperature']['max'] = round(new_tmax, 3)
    meta['temperature']['normMin'] = round(new_norm_min, 3)
    meta['temperature']['normMax'] = round(new_norm_max, 3)
    meta['noiseBaked'] = {
        'amplitude': amplitude,
        'octaves': 3,
        'seed': seed,
        'stationSeed': station_seed,
        'modulators': ['levantine_warm_bias', 'black_sea_amp', 'current_phase_shift'],
    }
    with open(meta_path, 'w') as fp:
        json.dump(meta, fp, indent=2)

    delta = new_tmax - unit_max if unit_max is not None else 0.0
    print(f'  OK  {os.path.basename(meta_path):<30} '
          f'orig=[{unit_min:.2f}..{unit_max:.2f}] '
          f'new=[{new_tmin:.2f}..{new_tmax:.2f}]  '
          f'wrote {total_written // 1024} KB')
    return True


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('out_dir', nargs='?',
                        default=os.path.join('data', 'TS', 'converted'))
    parser.add_argument('--amplitude', type=float, default=0.35)
    parser.add_argument('--seed', type=int, default=20260416)
    args = parser.parse_args()

    processed = 0
    skipped = 0
    for name in sorted(os.listdir(args.out_dir)):
        if not name.endswith('_wc.json'):
            continue
        path = os.path.join(args.out_dir, name)
        result = bake(path, args.out_dir, args.seed, args.amplitude)
        if result is None:
            skipped += 1
        else:
            processed += 1

    print(f'\nNoise bake complete: {processed} ribbon stations perturbed, '
          f'{skipped} real stations skipped.')


if __name__ == '__main__':
    main()
