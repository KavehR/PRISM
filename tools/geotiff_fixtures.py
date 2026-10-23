#!/usr/bin/env python3
"""
geotiff_fixtures.py — Write the small GeoTIFF test files of tests/fixtures/geotiff/.

The files are written by GDAL (through rasterio), so the tests check PRISM's
reader against the reference writer. Rows y count from the north edge,
columns x from the west; each value follows a formula the tests recompute:

  lonlat.tif     Float32 7 × 5, EPSG:4326, 1° cells from 10°E 45°N, DEFLATE
                 strips; sst = y*10 + x, no data -9999 at (y 2, x 3);
                 band "sst", unit degC
  dem_point.tif  Int16 6 × 4, EPSG:4326, AREA_OR_POINT=Point, 0.25° cells,
                 the first cell centred on 20°E 38°N; raw = y*100 + x,
                 scale 0.5, offset -10 (metres = raw*0.5 - 10), unit m
  bands.tif      Float32 4 × 3 × 3 bands, EPSG:4326, 0.5° cells from 5°W 36°N;
                 band b = b*100 + y*10 + x, named temperature, salinity, oxygen
  overviews.tif  Float32 256 × 128, EPSG:4326, 0.1° cells from 0°E 12.8°N,
                 tiles 64 × 64, DEFLATE + floating-point predictor; v = y*1000 + x;
                 overviews 1:2, 1:4, 1:8 by nearest (each block's first cell):
                 v = f*y*1000 + f*x
  depth.tif      Float32 3 × 2, EPSG:4326 + 5715 (MSL depth, metres down), no
                 unit or band name of its own, an image description
                 "Sea floor depth"; v = 1000 + y*10 + x
  lon360.tif     Float32 36 × 18, EPSG:4326, 10° cells from 0°E to 360°E;
                 v = y*100 + x (a global grid on 0–360)
  pacific.tif    Float32 2 × 2, EPSG:4326, 10° cells from 170°E (across 180°)
  utm.tif        Float32 4 × 3, EPSG:32632, 1000 m cells from 500000 E
                 4900000 N; v = y*10 + x
  rgb.tif        Byte 4 × 2 × 3 bands, RGB, EPSG:4326
  palette.tif    Byte 4 × 2, a colour table, EPSG:4326
  plain.tif      Float32 3 × 2, no placement at all

Usage: python -X utf8 tools/geotiff_fixtures.py
"""
import sys
import warnings
from pathlib import Path

import numpy as np
import rasterio
from rasterio.enums import Resampling
from rasterio.errors import NotGeoreferencedWarning
from rasterio.transform import from_origin

OUT = Path(__file__).resolve().parent.parent / 'tests/fixtures/geotiff'


def grid(h, w, f):
    y, x = np.mgrid[0:h, 0:w]
    return f(y, x)


def write(name, data, crs='EPSG:4326', transform=None, nodata=None, **opts):
    count = data.shape[0] if data.ndim == 3 else 1
    h, w = data.shape[-2:]
    profile = dict(driver='GTiff', width=w, height=h, count=count, dtype=data.dtype, crs=crs,
                   transform=transform, nodata=nodata, **opts)
    with rasterio.open(OUT / name, 'w', **{k: v for k, v in profile.items() if v is not None}) as ds:
        ds.write(data if data.ndim == 3 else data[np.newaxis])
        return ds


def main():
    OUT.mkdir(parents=True, exist_ok=True)

    sst = grid(5, 7, lambda y, x: y * 10 + x).astype('float32')
    sst[2, 3] = -9999
    with rasterio.open(OUT / 'lonlat.tif', 'w', driver='GTiff', width=7, height=5, count=1, dtype='float32',
                       crs='EPSG:4326', transform=from_origin(10, 45, 1, 1), nodata=-9999,
                       compress='deflate') as ds:
        ds.write(sst, 1)
        ds.set_band_description(1, 'sst')
        ds.units = ('degC',)

    raw = grid(4, 6, lambda y, x: y * 100 + x).astype('int16')
    # A point raster: the transform's origin is the first cell's corner, GDAL writes its centre as the tie point
    with rasterio.open(OUT / 'dem_point.tif', 'w', driver='GTiff', width=6, height=4, count=1, dtype='int16',
                       crs='EPSG:4326', transform=from_origin(20 - 0.125, 38 + 0.125, 0.25, 0.25)) as ds:
        ds.update_tags(AREA_OR_POINT='Point')
        ds.write(raw, 1)
        ds.scales = (0.5,)
        ds.offsets = (-10,)
        ds.units = ('m',)

    bands = np.stack([grid(3, 4, lambda y, x, b=b: b * 100 + y * 10 + x) for b in range(3)]).astype('float32')
    with rasterio.open(OUT / 'bands.tif', 'w', driver='GTiff', width=4, height=3, count=3, dtype='float32',
                       crs='EPSG:4326', transform=from_origin(-5, 36, 0.5, 0.5), photometric='minisblack') as ds:
        ds.write(bands)
        for b, name in enumerate(['temperature', 'salinity', 'oxygen']):
            ds.set_band_description(b + 1, name)

    v = grid(128, 256, lambda y, x: y * 1000 + x).astype('float32')
    with rasterio.open(OUT / 'overviews.tif', 'w', driver='GTiff', width=256, height=128, count=1,
                       dtype='float32', crs='EPSG:4326', transform=from_origin(0, 12.8, 0.1, 0.1),
                       tiled=True, blockxsize=64, blockysize=64, compress='deflate', predictor=3) as ds:
        ds.write(v, 1)
        ds.build_overviews([2, 4, 8], Resampling.nearest)
    for level, f in enumerate([2, 4, 8]):
        with rasterio.open(OUT / 'overviews.tif', overview_level=level) as ds:
            want = grid(128 // f, 256 // f, lambda y, x: f * y * 1000 + f * x)
            assert np.array_equal(ds.read(1), want), f'overview 1:{f}'

    with rasterio.open(OUT / 'depth.tif', 'w', driver='GTiff', width=3, height=2, count=1, dtype='float32',
                       crs='EPSG:4326+5715', transform=from_origin(30, 40, 1, 1)) as ds:
        ds.write(grid(2, 3, lambda y, x: 1000 + y * 10 + x).astype('float32'), 1)
        ds.update_tags(TIFFTAG_IMAGEDESCRIPTION='Sea floor depth')

    write('lon360.tif', grid(18, 36, lambda y, x: y * 100 + x).astype('float32'),
          transform=from_origin(0, 90, 10, 10))
    write('pacific.tif', grid(2, 2, lambda y, x: y * 10 + x).astype('float32'),
          transform=from_origin(170, 10, 10, 10))
    write('utm.tif', grid(3, 4, lambda y, x: y * 10 + x).astype('float32'), crs='EPSG:32632',
          transform=from_origin(500000, 4900000, 1000, 1000))
    rgb = np.stack([grid(2, 4, lambda y, x, c=c: (c * 80 + y * 4 + x) % 256) for c in range(3)]).astype('uint8')
    write('rgb.tif', rgb, transform=from_origin(0, 10, 1, 1), photometric='RGB')
    with rasterio.open(OUT / 'palette.tif', 'w', driver='GTiff', width=4, height=2, count=1, dtype='uint8',
                       crs='EPSG:4326', transform=from_origin(0, 10, 1, 1), photometric='palette') as ds:
        ds.write(grid(2, 4, lambda y, x: y * 4 + x).astype('uint8'), 1)
        ds.write_colormap(1, {i: (i * 30, 255 - i * 30, 128, 255) for i in range(8)})
    with warnings.catch_warnings():
        warnings.simplefilter('ignore', NotGeoreferencedWarning)
        with rasterio.open(OUT / 'plain.tif', 'w', driver='GTiff', width=3, height=2, count=1,
                           dtype='float32') as ds:
            ds.write(grid(2, 3, lambda y, x: y * 3 + x).astype('float32'), 1)

    for path in sorted(OUT.glob('*.tif')):
        print(f'{path.name:16s} {path.stat().st_size:7d} bytes')


if __name__ == '__main__':
    sys.exit(main())
