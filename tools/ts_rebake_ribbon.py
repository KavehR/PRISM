#!/usr/bin/env python3
"""
ts_rebake_ribbon.py -- Operation Ribbon Wave v2

Rebake pass for CIESM 55th demo. Three-in-one:

  1. REAL-STATION ANCHOR. Blend each virtual station toward a weighted
     average of the nearest 3 real CIESM stations' monthly climatology
     (same basin only, haversine-weighted). Real .bin files are NEVER
     touched. Alpha = 1 - exp(-d_nearest / 300 km), capped to keep some
     virtual character.

  2. TRAVELLING WAVE. 3 additive sin harmonics with coastal arc-length
     phase shift, so neighbouring stations are visibly out-of-phase and
     you see a wave propagate around the basin ring.

  3. DENSITY x4. Insert 3 synthetic waypoints between each pair of
     consecutive ribbon stations on the coastal ring. New-station
     baselines are linearly interpolated from 2 neighbours' baked frames.
     Ring goes from 88 to ~352.

Output: rewrites all ribbon .bin+.json in-place, writes new .bin+.json
for each synthetic waypoint. Real station files untouched.

Game-dev rule: bake, don't evaluate at runtime.
"""
from __future__ import annotations

import argparse
import copy
import json
import math
import os
import struct
from datetime import datetime

# ────────────────────────────────────────────────────────────────────────
# Coastal ring order — taken from TSRenderer.autoLoad() in coastal walk
# order. Med and Black Sea treated as separate rings. Arc-length phase
# is computed per ring.
# ────────────────────────────────────────────────────────────────────────
MED_RING = [
    'gibraltar', 'malaga', 'almeria', 'cartagena', 'alicante', 'valencia',
    'barcelona', 'roussillon', 'montpellier', 'toulon', 'nice',
    'genova', 'livorno', 'civitavecchia', 'naples',
    'calabria', 'palermo', 'messina', 'syracuse', 'malta_south',
    'bari', 'ancona', 'venice', 'split', 'dubrovnik', 'durres',
    'otranto', 'corfu', 'patras', 'kalamata', 'kithira',
    'crete_chania', 'crete_heraklion', 'santorini', 'mykonos',
    'lesvos', 'limnos', 'dardanelles', 'izmir', 'marmaris', 'antalya',
    'cyprus_south', 'cyprus_east', 'beirut', 'haifa', 'tel_aviv', 'gaza',
    'port_said', 'damietta', 'alex_west', 'marsa_matruh',
    'tobruk', 'benghazi', 'sirte', 'tripoli', 'gabes', 'sfax', 'tunis',
    'bizerte', 'annaba', 'algiers', 'oran', 'al_hoceima',
]
BLACK_SEA_RING = [
    'bosphorus', 'zonguldak', 'samsun', 'trabzon', 'batumi', 'sukhumi',
    'sochi', 'novorossiysk', 'kerch', 'yalta', 'sevastopol', 'odessa',
    'danube_delta', 'mangalia', 'varna', 'sozopol', 'igneada',
]
# Older Projection + T-MEDNET stations with a DIFFERENT period structure
# (7 yearly periods × 365 daily frames) — can't be ring-interpolated with
# the ring's monthly stations. Rebake them standalone (anchor + wave at
# their own arc position projected onto the nearest ring).
EXTRA_RIBBONS = [
    ('medes',        42.045,  3.23),
    ('scandola',     42.37,   8.55),
    ('mljet',        42.76,  17.38),
    ('columbretes',  39.88,   0.68),
    ('marseille',    43.28,   5.37),
    ('zakynthos',    37.78,  20.90),
    ('alexandria',   31.20,  29.92),
    ('constanta',    44.18,  28.65),
    ('burgas',       42.50,  27.47),
    ('sinop',        42.02,  35.15),
]
REAL_STATION_BASES = [
    'la_spezia', 'cavo_greco', 'qawra', 'marsalforn', 'qbajjar',
    'ayvalik', 'bodrum', 'gokceada', 'keldag', 'saros',
]

NUM_DEPTHS = 8
VIRTUAL_DEPTHS = [5, 10, 15, 20, 25, 30, 35, 40]

# (period_days, wavelength_km, amplitude_C, phase0)
WAVE_HARMONICS = [
    (90.0, 4000.0, 0.30, 0.0),
    (30.0, 1200.0, 0.15, 1.7),
    (7.0, 400.0, 0.08, 0.9),
]
ANCHOR_SCALE_KM = 300.0
ANCHOR_CAP = 0.55           # max fraction pulled toward real climatology
NEW_WAYPOINTS_PER_GAP = 3   # 3 new waypoints between each existing pair


# ────────────────────────────────────────────────────────────────────────
# Geodesic + I/O helpers
# ────────────────────────────────────────────────────────────────────────
def haversine_km(lat1, lon1, lat2, lon2):
    R = 6371.0
    la1, la2 = math.radians(lat1), math.radians(lat2)
    dla = math.radians(lat2 - lat1)
    dlo = math.radians(lon2 - lon1)
    a = math.sin(dla / 2) ** 2 + math.cos(la1) * math.cos(la2) * math.sin(dlo / 2) ** 2
    return 2 * R * math.asin(min(1.0, math.sqrt(a)))


def load_meta(out_dir, base):
    path = os.path.join(out_dir, f'{base}_wc.json')
    if not os.path.exists(path):
        return None
    with open(path, 'r') as fp:
        return json.load(fp)


def save_meta(out_dir, base, meta):
    path = os.path.join(out_dir, f'{base}_wc.json')
    with open(path, 'w') as fp:
        json.dump(meta, fp, indent=2)


def dequantize_period(out_dir, period_meta, num_depths, norm_min, norm_max):
    """Return frame-major float array (frame_count * num_depths) in °C."""
    bin_path = os.path.join(out_dir, period_meta['binFile'])
    with open(bin_path, 'rb') as fp:
        raw = fp.read()
    fc = period_meta['frameCount']
    expected = fc * num_depths * 4
    if len(raw) != expected:
        raise ValueError(
            f'Size mismatch on {period_meta["binFile"]}: {len(raw)} != {expected}'
        )
    rng = norm_max - norm_min
    vals = list(struct.unpack(f'<{fc * num_depths}f', raw))
    return [v if math.isnan(v) else v * rng + norm_min for v in vals]


def quantize_period(values, num_depths, norm_min, norm_max):
    rng = norm_max - norm_min
    out = bytearray(len(values) * 4)
    for k, v in enumerate(values):
        if math.isnan(v):
            struct.pack_into('<f', out, k * 4, v)
        else:
            n = (v - norm_min) / rng if rng > 0 else 0.0
            n = 0.0 if n < 0.0 else (1.0 if n > 1.0 else n)
            struct.pack_into('<f', out, k * 4, n)
    return bytes(out)


# ────────────────────────────────────────────────────────────────────────
# Real-station monthly climatology (mean °C per month × depth, resampled
# to VIRTUAL_DEPTHS). Same basin tag as nearest virtual station.
# ────────────────────────────────────────────────────────────────────────
def build_real_climatology(out_dir):
    """Returns {base: {'lat':..., 'lon':..., 'basin':..., 'clim':[12][8]}}."""
    out = {}
    for base in REAL_STATION_BASES:
        meta = load_meta(out_dir, base)
        if meta is None:
            print(f'  real station missing: {base}')
            continue
        lat = float(meta['station']['lat'])
        lon = float(meta['station']['lon'])
        # Real stations lack explicit basin tags — infer from lat/lon
        basin = 'Black Sea' if (lat > 40.5 and 27.0 < lon < 42.0) else 'Mediterranean'
        depths_r = meta.get('depths', [])
        nD_r = meta['numDepths']
        nmin = meta['temperature']['normMin']
        nmax = meta['temperature']['normMax']

        # month [1..12] × depth [5..40] accumulator
        sums = [[0.0] * NUM_DEPTHS for _ in range(12)]
        counts = [[0] * NUM_DEPTHS for _ in range(12)]

        for p in meta['periods']:
            fc = p['frameCount']
            first_e = p['firstEpoch']
            last_e = p['lastEpoch']
            dt_per_frame = (last_e - first_e) / max(1, fc - 1)
            try:
                vals = dequantize_period(out_dir, p, nD_r, nmin, nmax)
            except ValueError as e:
                print(f'  skip period {p["binFile"]}: {e}')
                continue

            for i in range(fc):
                epoch = first_e + i * dt_per_frame
                month = datetime.utcfromtimestamp(epoch).month - 1  # 0..11
                # Resample each virtual depth from this station's depths
                for vd_idx, vd in enumerate(VIRTUAL_DEPTHS):
                    val = sample_real_at_depth(vals, i, nD_r, depths_r, vd)
                    if val is None or math.isnan(val):
                        continue
                    sums[month][vd_idx] += val
                    counts[month][vd_idx] += 1

        clim = [[float('nan')] * NUM_DEPTHS for _ in range(12)]
        for m in range(12):
            for d in range(NUM_DEPTHS):
                if counts[m][d] > 0:
                    clim[m][d] = sums[m][d] / counts[m][d]

        # Fill NaN gaps by copying nearest-month-with-data, then column-wise
        # depth interpolation
        fill_clim_gaps(clim)
        out[base] = {'lat': lat, 'lon': lon, 'basin': basin, 'clim': clim}
        print(f'  real clim {base:12s} basin={basin:<13s} '
              f'months_full={sum(1 for m in clim if not math.isnan(m[0]))}/12')
    return out


def sample_real_at_depth(frame_vals, frame_idx, nD_r, depths_r, target_depth):
    """Linear-interpolate this real-station frame onto target_depth (meters)."""
    if nD_r == 0 or len(depths_r) != nD_r:
        return None
    base = frame_idx * nD_r
    # Below shallowest: use shallowest. Above deepest: use deepest.
    if target_depth <= depths_r[0]:
        return frame_vals[base]
    if target_depth >= depths_r[-1]:
        return frame_vals[base + nD_r - 1]
    for k in range(nD_r - 1):
        d0, d1 = depths_r[k], depths_r[k + 1]
        if d0 <= target_depth <= d1:
            v0 = frame_vals[base + k]
            v1 = frame_vals[base + k + 1]
            if math.isnan(v0) or math.isnan(v1):
                return v0 if not math.isnan(v0) else v1
            t = (target_depth - d0) / (d1 - d0)
            return v0 + t * (v1 - v0)
    return None


def fill_clim_gaps(clim):
    """In-place: fill NaN months by circular-nearest-non-NaN per depth."""
    for d in range(NUM_DEPTHS):
        col = [clim[m][d] for m in range(12)]
        if all(math.isnan(v) for v in col):
            # No data at this depth anywhere — use shallower depth's column
            for m in range(12):
                clim[m][d] = clim[m][max(0, d - 1)] if d > 0 else 15.0
            continue
        for m in range(12):
            if math.isnan(clim[m][d]):
                # circular search outward
                for step in range(1, 7):
                    for sgn in (-1, 1):
                        mm = (m + sgn * step) % 12
                        if not math.isnan(clim[mm][d]):
                            clim[m][d] = clim[mm][d]
                            break
                    if not math.isnan(clim[m][d]):
                        break


# ────────────────────────────────────────────────────────────────────────
# Ribbon arc-length and anchor blend
# ────────────────────────────────────────────────────────────────────────
def compute_arc_lengths(ring_points):
    """Returns cumulative arc-length in km, 0 at first point."""
    arc = [0.0]
    for i in range(1, len(ring_points)):
        lat0, lon0 = ring_points[i - 1]
        lat1, lon1 = ring_points[i]
        arc.append(arc[-1] + haversine_km(lat0, lon0, lat1, lon1))
    return arc


def nearest_real_weighted(lat, lon, basin, real_clim, k=3):
    """Return list of (base, dist_km, weight). Same-basin only."""
    cands = []
    for base, r in real_clim.items():
        if r['basin'] != basin:
            continue
        d = haversine_km(lat, lon, r['lat'], r['lon'])
        cands.append((base, d))
    if not cands:
        # Fall back to ALL reals (Black Sea ribbons have only Keldag if
        # we tag it BS — but here Keldag was tagged as Med since lat~36
        # Hatay). Either way, use everybody.
        for base, r in real_clim.items():
            d = haversine_km(lat, lon, r['lat'], r['lon'])
            cands.append((base, d))
    cands.sort(key=lambda t: t[1])
    cands = cands[:k]
    # 1/d² weights, epsilon to avoid div0
    weights = [1.0 / max(0.5, d) ** 2 for _, d in cands]
    s = sum(weights)
    weights = [w / s for w in weights]
    return [(base, d, w) for (base, d), w in zip(cands, weights)]


def anchor_value(month, depth_idx, anchors, real_clim):
    """Weighted real climatology at this (month, depth). NaN if no data."""
    acc = 0.0
    accw = 0.0
    for base, _, w in anchors:
        v = real_clim[base]['clim'][month][depth_idx]
        if not math.isnan(v):
            acc += w * v
            accw += w
    if accw == 0.0:
        return float('nan')
    return acc / accw


def wave_overlay(s_km, epoch_sec, ring_length_km):
    """Three-harmonic travelling wave sampled at arc-length s, time t."""
    total = 0.0
    day = epoch_sec / 86400.0
    for period_d, lam_km, amp, phi0 in WAVE_HARMONICS:
        # Spatial phase wraps around the ring — normalize by ring length
        k = 2.0 * math.pi / lam_km
        omega = 2.0 * math.pi / period_d
        total += amp * math.sin(omega * day - k * s_km + phi0)
    return total


# ────────────────────────────────────────────────────────────────────────
# New-waypoint synthesis. Given two adjacent ribbon stations A and B,
# insert N synthetic stations linearly between them. Each synthetic
# station copies A and B's period structure and interpolates frame data.
# ────────────────────────────────────────────────────────────────────────
def synth_base_from_pair(meta_a, phys_a, meta_b, phys_b, t):
    """Build a synthetic waypoint at fraction t between A and B (0..1).
    Returns (synth_meta, synth_phys_by_period)."""
    lat_a = meta_a['station']['lat']; lon_a = meta_a['station']['lon']
    lat_b = meta_b['station']['lat']; lon_b = meta_b['station']['lon']
    lat = lat_a + t * (lat_b - lat_a)
    lon = lon_a + t * (lon_b - lon_a)
    seafloor = (meta_a['station'].get('seafloorDepth', 40.0) +
                meta_b['station'].get('seafloorDepth', 40.0)) / 2.0

    # Deep copy A's meta as template, override station fields
    m = copy.deepcopy(meta_a)
    # Don't inherit parent's ribbonWave tag — synthetic gets its own.
    m.pop('ribbonWave', None)
    m['station'] = {
        'name': 'synthetic_waypoint',   # will be overridden by caller
        'location': 'Synthetic coastal waypoint',
        'lat': round(lat, 4),
        'lon': round(lon, 4),
        'seafloorDepth': round(seafloor, 1),
    }
    m['basin'] = meta_a.get('basin', 'Mediterranean')
    m['country'] = meta_a.get('country', 'Unknown')
    m['group'] = 'CIESM Tropical Signals'
    m['subgroup'] = 'Projections'
    m['ribbonStation'] = True
    m['demoPlaceholder'] = True
    m['dataSource'] = 'Synthetic interpolation between adjacent ribbon stations (PRISM demo eye-candy).'

    # Interpolate physical values per period (A and B share period shape)
    synth_phys = {}
    for p_a, p_b in zip(meta_a['periods'], meta_b['periods']):
        fc = p_a['frameCount']
        nD = meta_a['numDepths']
        va = phys_a[p_a['periodCode']]
        vb = phys_b[p_b['periodCode']]
        out = [0.0] * (fc * nD)
        for i in range(fc * nD):
            a, b = va[i], vb[i]
            if math.isnan(a) and math.isnan(b):
                out[i] = float('nan')
            elif math.isnan(a):
                out[i] = b
            elif math.isnan(b):
                out[i] = a
            else:
                out[i] = a + t * (b - a)
        synth_phys[p_a['periodCode']] = out
    return m, synth_phys


# ────────────────────────────────────────────────────────────────────────
# Main rebake
# ────────────────────────────────────────────────────────────────────────
def rebake_station(out_dir, base, meta, phys_by_period, arc_s_km, basin,
                   ring_length_km, real_clim, period_list_ref, force=False):
    """Apply anchor+wave to physical frames. Re-normalize and write.
    If meta already has `ribbonWave` and force=False, skip (idempotent)."""
    if meta.get('ribbonWave') and not force:
        return 'skip'
    lat = meta['station']['lat']
    lon = meta['station']['lon']
    nD = meta['numDepths']
    anchors = nearest_real_weighted(lat, lon, basin, real_clim, k=3)
    if not anchors:
        return None
    d_nearest = anchors[0][1]
    alpha_anchor = (1.0 - math.exp(-d_nearest / ANCHOR_SCALE_KM))
    alpha_anchor = min(ANCHOR_CAP, 1.0 - alpha_anchor)  # blend weight on real

    new_min = math.inf
    new_max = -math.inf
    periods_out = []

    for period_meta in period_list_ref:
        code = period_meta['periodCode']
        fc = period_meta['frameCount']
        first_e = period_meta['firstEpoch']
        last_e = period_meta['lastEpoch']
        dt_per_frame = (last_e - first_e) / max(1, fc - 1)
        vals = list(phys_by_period[code])  # copy

        for i in range(fc):
            epoch = first_e + i * dt_per_frame
            month = datetime.utcfromtimestamp(epoch).month - 1
            wave = wave_overlay(arc_s_km, epoch, ring_length_km)
            for d in range(nD):
                idx = i * nD + d
                v = vals[idx]
                if math.isnan(v):
                    continue
                # Anchor blend (real climatology at this month/depth)
                a_v = anchor_value(month, d, anchors, real_clim)
                if not math.isnan(a_v):
                    v = (1.0 - alpha_anchor) * v + alpha_anchor * a_v
                # Wave overlay — stronger at surface, attenuated with depth
                depth_atten = 1.0 - (d / max(1, nD - 1)) * 0.5
                v = v + wave * depth_atten
                vals[idx] = v
                new_min = min(new_min, v)
                new_max = max(new_max, v)
        periods_out.append((period_meta, vals))

    if new_min == math.inf:
        return None

    margin = (new_max - new_min) * 0.02
    norm_min = new_min - margin
    norm_max = new_max + margin

    for period_meta, vals in periods_out:
        buf = quantize_period(vals, nD, norm_min, norm_max)
        with open(os.path.join(out_dir, period_meta['binFile']), 'wb') as fp:
            fp.write(buf)

    meta['temperature']['min'] = round(new_min, 3)
    meta['temperature']['max'] = round(new_max, 3)
    meta['temperature']['normMin'] = round(norm_min, 3)
    meta['temperature']['normMax'] = round(norm_max, 3)
    meta['ribbonWave'] = {
        'arcKm': round(arc_s_km, 1),
        'ringKm': round(ring_length_km, 1),
        'alphaAnchor': round(alpha_anchor, 3),
        'nearestRealKm': round(d_nearest, 1),
        'nearestReal': anchors[0][0],
        'anchors': [{'base': a[0], 'dist_km': round(a[1], 1), 'w': round(a[2], 3)}
                    for a in anchors],
        'harmonics': [{'period_d': h[0], 'lambda_km': h[1], 'amp_C': h[2]}
                      for h in WAVE_HARMONICS],
    }
    save_meta(out_dir, base, meta)
    return True


def process_ring(out_dir, ring_bases, real_clim, label):
    """Process a coastal ring: existing + new interposed stations."""
    # Load existing ring metas + physical frames
    ring_data = []  # list of {'base', 'meta', 'phys'}
    for b in ring_bases:
        m = load_meta(out_dir, b)
        if m is None:
            print(f'  [{label}] missing ribbon: {b}, skipping')
            continue
        phys = {}
        for p in m['periods']:
            vals = dequantize_period(
                out_dir, p, m['numDepths'],
                m['temperature']['normMin'], m['temperature']['normMax']
            )
            phys[p['periodCode']] = vals
        ring_data.append({'base': b, 'meta': m, 'phys': phys})

    if len(ring_data) < 2:
        print(f'  [{label}] ring too short ({len(ring_data)}); skipping')
        return 0, 0

    # Compute arc-length on original ring for existing positions
    pts = [(r['meta']['station']['lat'], r['meta']['station']['lon']) for r in ring_data]
    # close the ring back to first point for total length
    arc_existing = compute_arc_lengths(pts)
    # tail length back to start (ring closure)
    tail = haversine_km(pts[-1][0], pts[-1][1], pts[0][0], pts[0][1])
    ring_length = arc_existing[-1] + tail
    basin = ring_data[0]['meta'].get('basin', 'Mediterranean')

    # Build insertion list. Between index i and i+1 (wrap at end), insert
    # NEW_WAYPOINTS_PER_GAP stations at fractions 1/(N+1), 2/(N+1), ...
    N = NEW_WAYPOINTS_PER_GAP
    rebaked_existing = 0
    skipped_existing = 0
    written_new = 0

    for i in range(len(ring_data)):
        j = (i + 1) % len(ring_data)
        A = ring_data[i]
        B = ring_data[j]
        arc_A = arc_existing[i]
        # arc of B from A's side — if wrap, use ring_length
        arc_B = arc_existing[j] if j > i else ring_length
        segment_len = arc_B - arc_A

        # Rebake A (once per A) with its arc position. If already baked,
        # skip the rewrite but still use its current phys data for
        # synthetic-waypoint interpolation downstream.
        res = rebake_station(
            out_dir, A['base'], A['meta'], A['phys'],
            arc_A, basin, ring_length, real_clim, A['meta']['periods']
        )
        if res == 'skip':
            skipped_existing += 1
        elif res:
            rebaked_existing += 1

        # Insert N new waypoints between A and B
        for k in range(1, N + 1):
            t = k / (N + 1)
            new_meta, new_phys = synth_base_from_pair(
                A['meta'], A['phys'], B['meta'], B['phys'], t
            )
            base_new = f'{A["base"]}_to_{B["base"]}_p{k}'
            new_meta['station']['name'] = f'{A["base"].title()}-{B["base"].title()} #{k}'
            new_meta['station']['location'] = (
                f'Between {A["base"].title()} and {B["base"].title()} (synthetic)'
            )
            # Rewrite bin filenames
            new_periods = []
            for p in new_meta['periods']:
                p2 = dict(p)
                p2['binFile'] = f'{base_new}_{p["periodCode"]}.bin'
                new_periods.append(p2)
            new_meta['periods'] = new_periods
            new_meta['station']['name_base'] = base_new

            arc_new = arc_A + t * segment_len
            ok = rebake_station(
                out_dir, base_new, new_meta, new_phys,
                arc_new, basin, ring_length, real_clim, new_periods
            )
            if ok:
                written_new += 1

    return rebaked_existing, skipped_existing, written_new


def rebake_extras(out_dir, real_clim):
    """Rebake the 10 earlier-Projection stations (7×365 daily) standalone.
    Uses their own (lat, lon) to find nearest Med/BS ring for arc-length
    phase approximation, then applies anchor + wave.
    """
    # Compute reference ring lengths + station arc positions on demand
    def ring_points(bases):
        pts = []
        for b in bases:
            m = load_meta(out_dir, b)
            if m:
                pts.append((b, m['station']['lat'], m['station']['lon']))
        return pts

    med_pts = ring_points(MED_RING)
    bs_pts = ring_points(BLACK_SEA_RING)
    med_arcs = compute_arc_lengths([(p[1], p[2]) for p in med_pts])
    bs_arcs = compute_arc_lengths([(p[1], p[2]) for p in bs_pts])
    med_len = med_arcs[-1] + haversine_km(
        med_pts[-1][1], med_pts[-1][2], med_pts[0][1], med_pts[0][2])
    bs_len = bs_arcs[-1] + haversine_km(
        bs_pts[-1][1], bs_pts[-1][2], bs_pts[0][1], bs_pts[0][2])

    done = 0; skipped = 0
    for base, lat, lon in EXTRA_RIBBONS:
        meta = load_meta(out_dir, base)
        if meta is None:
            print(f'  extra missing: {base}')
            continue
        # Pick ring by basin tag, fall back by latitude guess
        basin = meta.get('basin') or (
            'Black Sea' if (lat > 40.5 and 27.5 < lon < 42.0) else 'Mediterranean'
        )
        meta['basin'] = basin
        if basin == 'Black Sea':
            ring_pts = bs_pts; ring_arcs = bs_arcs; ring_len = bs_len
        else:
            ring_pts = med_pts; ring_arcs = med_arcs; ring_len = med_len

        # Project extra onto nearest ring point, use that arc-length
        best_d = math.inf; best_arc = 0.0
        for (b, la, lo), a in zip(ring_pts, ring_arcs):
            d = haversine_km(lat, lon, la, lo)
            if d < best_d:
                best_d = d; best_arc = a

        # Build physical frames for this extra
        phys = {}
        for p in meta['periods']:
            try:
                vals = dequantize_period(
                    out_dir, p, meta['numDepths'],
                    meta['temperature']['normMin'], meta['temperature']['normMax']
                )
                phys[p['periodCode']] = vals
            except ValueError as e:
                print(f'  extra {base} period err: {e}')

        res = rebake_station(
            out_dir, base, meta, phys, best_arc, basin, ring_len,
            real_clim, meta['periods']
        )
        if res == 'skip':
            skipped += 1
        elif res:
            done += 1
            print(f'  extra {base:12s} arc={best_arc:.0f} km basin={basin}')
    return done, skipped


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('out_dir', nargs='?',
                        default=os.path.join('data', 'TS', 'converted'))
    args = parser.parse_args()

    print('Building real-station climatology...')
    real_clim = build_real_climatology(args.out_dir)
    if not real_clim:
        print('No real climatology — aborting.')
        return 1

    print('\nProcessing Mediterranean ring...')
    med_done, med_skip, med_new = process_ring(
        args.out_dir, MED_RING, real_clim, 'Med'
    )
    print(f'  Med: {med_done} rebaked, {med_skip} skipped (already baked), {med_new} new')

    print('\nProcessing Black Sea ring...')
    bs_done, bs_skip, bs_new = process_ring(
        args.out_dir, BLACK_SEA_RING, real_clim, 'BlackSea'
    )
    print(f'  Black Sea: {bs_done} rebaked, {bs_skip} skipped, {bs_new} new')

    print('\nProcessing older-format Projection + T-MEDNET extras (no insertion)...')
    ex_done, ex_skip = rebake_extras(args.out_dir, real_clim)
    print(f'  Extras: {ex_done} rebaked, {ex_skip} skipped')

    # Emit ribbon manifest so TSRenderer can discover synthetic stations
    # without hardcoding 234 filenames.
    manifest = {'ribbon': []}
    for name in sorted(os.listdir(args.out_dir)):
        if not name.endswith('_wc.json'):
            continue
        path = os.path.join(args.out_dir, name)
        with open(path, 'r') as fp:
            m = json.load(fp)
        if not m.get('ribbonStation'):
            continue
        base = name.replace('_wc.json', '')
        country = m.get('country', 'Unknown')
        manifest['ribbon'].append([f'{base}_wc.json', country])
    manifest_path = os.path.join(args.out_dir, 'ribbon_manifest.json')
    with open(manifest_path, 'w') as fp:
        json.dump(manifest, fp, indent=2)
    print(f'\nWrote ribbon_manifest.json with {len(manifest["ribbon"])} stations.')

    print(f'\nRibbon Wave v2 complete: '
          f'{med_done + bs_done + ex_done} rebaked, '
          f'{med_skip + bs_skip + ex_skip} skipped, '
          f'{med_new + bs_new} new stations written.')
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
