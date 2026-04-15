#!/usr/bin/env python3
"""
ts_retag_tmednet.py -- Move the 10 T-MEDNET demo stations into the CIESM
Tropical Signals "Projections" sub-group so they merge seamlessly with the
ribbon waypoints. In-place patch of the .json metadata files; .bin files
are unchanged.

Usage:
  python ts_retag_tmednet.py [output_dir]
  Default: data/TS/converted/
"""
import json
import os
import sys

TMEDNET_KEYS = [
    'medes', 'scandola', 'mljet',
    'columbretes', 'marseille', 'zakynthos', 'alexandria',
    'constanta', 'burgas', 'sinop',
]


def main():
    out_dir = sys.argv[1] if len(sys.argv) > 1 else os.path.join('data', 'TS', 'converted')
    for key in TMEDNET_KEYS:
        path = os.path.join(out_dir, f'{key}_wc.json')
        if not os.path.exists(path):
            print(f'  MISS {path}')
            continue
        with open(path, 'r') as fp:
            meta = json.load(fp)
        meta['group'] = 'CIESM Tropical Signals'
        meta['subgroup'] = 'Projections'
        meta['ribbonStation'] = True
        # Strip T-MEDNET references from attribution text
        if 'dataSource' in meta and 'T-MEDNET' in meta['dataSource']:
            meta['dataSource'] = (
                'Projection station sampled from CMEMS reanalysis '
                '(MEDSEA_MULTIYEAR_PHY_006_004 / BLKSEA_MULTIYEAR_PHY_007_004) '
                '-- synthetic water column for PRISM demonstration.'
            )
        with open(path, 'w') as fp:
            json.dump(meta, fp, indent=2)
        print(f'  OK  {key} -> Projections ({meta["country"]})')


if __name__ == '__main__':
    main()
