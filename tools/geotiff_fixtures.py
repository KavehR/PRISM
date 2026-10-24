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
  rgb.tif        Byte 4 × 2 × 3 bands, RGB, EPSG:4326, 1° cells from 0°E 10°N;
                 band c = (c*80 + y*4 + x) % 256
  palette.tif    Byte 4 × 2, a colour table, EPSG:4326, as rgb.tif; entry
                 i = (i*30, 255 - i*30, 128), pixels y*4 + x
  plain.tif      Float32 3 × 2, no placement at all

Pictures, placed as rgb.tif unless said (pictures.json: GDAL's RGBA of each
but utm_rgb, row by row from the north, alpha from its alpha band, no data or mask):

  rgba.tif           Byte 4 × 2 × 4, RGB + alpha: colours of rgb.tif, alpha (y*4 + x) * 36
  ycbcr.tif          Byte 32 × 32 × 3, JPEG in YCbCr, tiles 16 × 16, 0.1° cells from
                     20°E 40°N, with GDAL's internal mask: its 8 western columns no data
  cmyk.tif           Byte 4 × 2 × 4, CMYK (GDAL reads it as RGBA)
  rgb16.tif          UInt16 4 × 2 × 3, RGB, the colours of rgb.tif × 257
  rgb_nodata.tif     Byte 4 × 2 × 3, RGB, no data 0: the first pixel black (no data),
                     the second (0, 0, 1)
  palette_nodata.tif Byte 4 × 2, the colour table of palette.tif, no data 3
  utm_rgb.tif        Byte 40 × 30 × 3, RGB, placed as utm.tif (UTM 32N), colours
                     (x*6, y*8, 100)

Grids in other systems, v = y*100 + x (redrawn onto latitude/longitude):

  utm.tif        40 × 30, EPSG:32632 (UTM 32N), 1000 m cells from 500000 E 4900000 N
  web.tif        6 × 4, EPSG:3857 (Web Mercator), 50 km cells from 1000000 E 5000000 N
  ed50.tif       6 × 4, EPSG:4230 (degrees on ED50), 0.5° cells from 2°E 42°N
  lcc.tif        30 × 20, a Lambert conformal conic of its own (no EPSG number:
                 GDAL's user-defined keys), 5 km cells
  polar.tif      40 × 40, a north polar stereographic of its own (latitude of
                 true scale 71°), 50 km cells around the pole
  feet.tif       8 × 6, a Transverse Mercator of its own on NAD83 in US survey
                 feet (false easting in feet), 1 km cells

systems.json: for each of them, cell centres in its system (x, y) and in
degrees on WGS 84 (lon, lat) by PROJ, from the system GDAL wrote (ED50 with
the table's shift, EPSG:1133).

Usage: python -X utf8 tools/geotiff_fixtures.py
"""
import json
import sys
import warnings
from pathlib import Path

import numpy as np
import rasterio
from pyproj import CRS as ProjCRS, Transformer
from rasterio.crs import CRS
from rasterio.enums import ColorInterp, Resampling
from rasterio.errors import NotGeoreferencedWarning
from rasterio.transform import from_origin

OUT = Path(__file__).resolve().parent.parent / 'tests/fixtures/geotiff'
FT = 1200 / 3937  # metres in a US survey foot
# name: (system, width, height, transform)
OTHER_SYSTEMS = {
    'utm': ('EPSG:32632', 40, 30, from_origin(500000, 4900000, 1000, 1000)),
    'web': ('EPSG:3857', 6, 4, from_origin(1000000, 5000000, 50000, 50000)),
    'ed50': ('EPSG:4230', 6, 4, from_origin(2, 42, 0.5, 0.5)),
    'lcc': ('+proj=lcc +lat_1=40 +lat_2=46 +lat_0=43 +lon_0=10 +x_0=500000 +y_0=100000 +datum=WGS84 +units=m',
            30, 20, from_origin(300000, 400000, 5000, 5000)),
    'polar': ('+proj=stere +lat_0=90 +lat_ts=71 +lon_0=-40 +x_0=0 +y_0=0 +datum=WGS84 +units=m',
              40, 40, from_origin(-1000000, 1000000, 50000, 50000)),
    'feet': ('+proj=tmerc +lat_0=0 +lon_0=-81 +k=0.9999 +x_0=200000 +y_0=0 +datum=NAD83 +units=us-ft',
             8, 6, from_origin(200000 / FT, 3000000 / FT, 1000 / FT, 1000 / FT)),
}
# The table's ED50 shift, so the reference is the shift PRISM applies (PROJ would pick a local one)
ED50_TABLE = '+proj=longlat +ellps=intl +towgs84=-87,-98,-121,0,0,0,0 +no_defs'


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


def rgba_of(path):
    """GDAL's RGBA of a picture, row by row from the north: its colours (a colour table's
    entries; 16 bits brought to 8), alpha from its alpha band, else its no data or mask"""
    with rasterio.open(path) as ds:
        data = ds.read()
        if ds.count == 1:
            table = ds.colormap(1)
            colours = np.stack([np.vectorize(lambda v, c=c: table[int(v)][c])(data[0]) for c in range(3)])
        else:
            colours = data[:3]
        if colours.dtype == np.uint16:
            colours = np.round(colours / 257)
        alpha = data[3] if ds.count == 4 and ds.colorinterp[3] == ColorInterp.alpha else ds.dataset_mask()
        rgba = np.concatenate([colours.astype('uint8'), alpha[np.newaxis].astype('uint8')])
        return {'width': ds.width, 'height': ds.height, 'rgba': rgba.transpose(1, 2, 0).reshape(-1).tolist()}


def pictures(rgb):
    """The picture files beside rgb.tif and palette.tif, and pictures.json"""
    place = from_origin(0, 10, 1, 1)
    alpha = grid(2, 4, lambda y, x: (y * 4 + x) * 36).astype('uint8')
    write('rgba.tif', np.concatenate([rgb, alpha[np.newaxis]]), transform=place, photometric='RGB', alpha='YES')

    smooth = np.stack([grid(32, 32, lambda y, x: x * 8), grid(32, 32, lambda y, x: y * 8),
                       np.full((32, 32), 128)]).astype('uint8')
    with rasterio.Env(GDAL_TIFF_INTERNAL_MASK=True):
        with rasterio.open(OUT / 'ycbcr.tif', 'w', driver='GTiff', width=32, height=32, count=3, dtype='uint8',
                           crs='EPSG:4326', transform=from_origin(20, 40, 0.1, 0.1), photometric='YCBCR',
                           compress='JPEG', tiled=True, blockxsize=16, blockysize=16) as ds:
            ds.write(smooth)
            mask = np.full((32, 32), 255, 'uint8')
            mask[:, :8] = 0
            ds.write_mask(mask)

    cmyk = np.stack([grid(2, 4, lambda y, x, v=v: v + y * 16 + x * 8) for v in (0, 64, 128, 32)]).astype('uint8')
    write('cmyk.tif', cmyk, transform=place, photometric='CMYK')
    write('rgb16.tif', rgb.astype('uint16') * 257, transform=place, photometric='RGB')
    nodata = rgb.copy()
    nodata[:, 0, 0] = 0
    nodata[:, 0, 1] = (0, 0, 1)
    write('rgb_nodata.tif', nodata, transform=place, photometric='RGB', nodata=0)

    system, w, h, transform = OTHER_SYSTEMS['utm']
    colours = np.stack([grid(h, w, lambda y, x: x * 6), grid(h, w, lambda y, x: y * 8),
                        np.full((h, w), 100)]).astype('uint8')
    write('utm_rgb.tif', colours, crs=system, transform=transform, photometric='RGB')

    names = ['rgb', 'palette', 'rgba', 'ycbcr', 'cmyk', 'rgb16', 'rgb_nodata', 'palette_nodata']
    reference = {name: rgba_of(OUT / f'{name}.tif') for name in names}
    (OUT / 'pictures.json').write_text(json.dumps(reference) + '\n', encoding='utf-8', newline='\n')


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
    systems = {}
    wgs84 = ProjCRS.from_epsg(4326)
    for name, (system, w, h, transform) in OTHER_SYSTEMS.items():
        crs = CRS.from_user_input(system) if system.startswith('EPSG') else CRS.from_proj4(system)
        write(f'{name}.tif', grid(h, w, lambda y, x: y * 100 + x).astype('float32'), crs=crs, transform=transform)
        with rasterio.open(OUT / f'{name}.tif') as ds:
            written = ProjCRS.from_wkt(ds.crs.to_wkt())
        source = ProjCRS.from_proj4(ED50_TABLE) if name == 'ed50' else written
        to_wgs84 = Transformer.from_crs(source, wgs84, always_xy=True)
        points = []
        for c, r in [(0, 0), (w - 1, h - 1), (w // 2, h // 2), (1, h - 2)]:
            x, y = transform * (c + 0.5, r + 0.5)
            lon, lat = to_wgs84.transform(x, y)
            points.append({'c': c, 'r': r, 'x': x, 'y': y, 'lon': lon, 'lat': lat})
        systems[name] = {'width': w, 'height': h, 'points': points}
    (OUT / 'systems.json').write_text(json.dumps(systems, indent=1) + '\n', encoding='utf-8', newline='\n')

    rgb = np.stack([grid(2, 4, lambda y, x, c=c: (c * 80 + y * 4 + x) % 256) for c in range(3)]).astype('uint8')
    write('rgb.tif', rgb, transform=from_origin(0, 10, 1, 1), photometric='RGB')
    colour_table = {i: (i * 30, 255 - i * 30, 128, 255) for i in range(8)}
    for name, nodata in [('palette.tif', None), ('palette_nodata.tif', 3)]:
        with rasterio.open(OUT / name, 'w', driver='GTiff', width=4, height=2, count=1, dtype='uint8',
                           crs='EPSG:4326', transform=from_origin(0, 10, 1, 1), photometric='palette',
                           **({'nodata': nodata} if nodata is not None else {})) as ds:
            ds.write(grid(2, 4, lambda y, x: y * 4 + x).astype('uint8'), 1)
            ds.write_colormap(1, colour_table)
    pictures(rgb)
    with warnings.catch_warnings():
        warnings.simplefilter('ignore', NotGeoreferencedWarning)
        with rasterio.open(OUT / 'plain.tif', 'w', driver='GTiff', width=3, height=2, count=1,
                           dtype='float32') as ds:
            ds.write(grid(2, 3, lambda y, x: y * 3 + x).astype('float32'), 1)

    for path in sorted(OUT.glob('*.tif')):
        print(f'{path.name:16s} {path.stat().st_size:7d} bytes')


if __name__ == '__main__':
    sys.exit(main())
