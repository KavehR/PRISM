#!/usr/bin/env python3
"""
zarr_fixtures.py — Write the small Zarr test stores of tests/fixtures/zarr/.

The stores are written by zarr-python itself (with numcodecs' codecs), so
the tests check PRISM's ZarrReader against the reference writer. Each value
follows a formula the tests recompute:

  grid_v2.zarr   format 2, consolidated (.zmetadata), xarray's dimension names:
                 temp (time 3, lat 5, lon 7) float32 in chunks 2 x 2 x 3, Blosc
                 LZ4 + byte shuffle (numcodecs' default) = t*100 + y*10 + x, NaN
                 at [1, 2, 3], chunk 1.1.2 removed (its cells: the fill value,
                 NaN); big (n 8192) float32 in chunks of 6000 (Blosc compresses
                 them: split streams) = i % 97 / 4; salt (lat, lon) int16 zlib =
                 y*21 + x*3 + 3500, fill -999 at [0, 0], scale_factor 0.01; be
                 (lat, lon) big-endian float64, no compressor = (y*7 + x) / 4; gz
                 (lat, lon) float32 gzip = y*7 + x - 17.5; lat 30..34, lon 0..6,
                 time 0..2 (days since 2020-01-01)
  grid_v3.zarr   format 3, consolidated: temp as above (codecs bytes + blosc),
                 salt as above (bytes + gzip), dimension_names

Usage: python tools/zarr_fixtures.py   (from the repository's root)
"""
import os
import shutil
import sys

import numcodecs
import numpy as np
import zarr

out = sys.argv[1] if len(sys.argv) > 1 else os.path.join("tests", "fixtures", "zarr")
os.makedirs(out, exist_ok=True)

t, y, x = np.meshgrid(np.arange(3), np.arange(5), np.arange(7), indexing="ij")
temp = (t * 100 + y * 10 + x).astype("f4")
temp[1, 2, 3] = np.nan
salt = (np.arange(35).reshape(5, 7) * 3 + 3500).astype("i2")
salt[0, 0] = -999
be = (np.arange(35).reshape(5, 7) / 4.0).astype(">f8")
gz = (np.arange(35).reshape(5, 7) - 17.5).astype("f4")

# Format 2
p2 = os.path.join(out, "grid_v2.zarr")
shutil.rmtree(p2, ignore_errors=True)
g = zarr.open_group(p2, mode="w", zarr_format=2)
g.attrs.update({"title": "PRISM Zarr test grid", "Conventions": "CF-1.8"})


def v2(name, data, dims, chunks, compressor, attrs=None, fill=None):
    a = g.create_array(name, shape=data.shape, dtype=data.dtype, chunks=chunks, compressors=compressor, fill_value=fill)
    a[...] = data
    a.attrs.update({"_ARRAY_DIMENSIONS": dims, **(attrs or {})})


blosc = numcodecs.Blosc(cname="lz4", clevel=5, shuffle=numcodecs.Blosc.SHUFFLE)
v2("temp", temp, ["time", "lat", "lon"], (2, 2, 3), blosc, {"units": "degC", "long_name": "temperature"}, np.nan)
v2("salt", salt, ["lat", "lon"], (5, 7), numcodecs.Zlib(level=5), {"scale_factor": 0.01, "units": "PSU"}, -999)
v2("be", be, ["lat", "lon"], (2, 4), None)
v2("gz", gz, ["lat", "lon"], (5, 7), numcodecs.GZip(level=5))
# A longer one: Blosc compresses it (LZ4, split streams, byte shuffle), value i % 97 / 4
v2("big", (np.arange(8192) % 97 / 4).astype("f4"), ["n"], (6000,), blosc)
v2("lat", np.arange(30, 35, dtype="f8"), ["lat"], (5,), blosc, {"units": "degrees_north", "standard_name": "latitude"})
v2("lon", np.arange(0, 7, dtype="f8"), ["lon"], (7,), blosc, {"units": "degrees_east", "standard_name": "longitude"})
v2("time", np.array([0, 1, 2], dtype="f8"), ["time"], (3,), blosc, {"units": "days since 2020-01-01", "standard_name": "time"})
zarr.consolidate_metadata(p2)
# A chunk the store lacks: its values are the fill value
os.remove(os.path.join(p2, "temp", "1.1.2"))

# Format 3
p3 = os.path.join(out, "grid_v3.zarr")
shutil.rmtree(p3, ignore_errors=True)
g3 = zarr.open_group(p3, mode="w", zarr_format=3)
g3.attrs.update({"title": "PRISM Zarr test grid, format 3"})
a = g3.create_array(
    "temp",
    shape=temp.shape,
    dtype="float32",
    chunks=(2, 2, 3),
    compressors=zarr.codecs.BloscCodec(cname="lz4", clevel=5, shuffle="shuffle"),
    fill_value=np.nan,
    dimension_names=["time", "lat", "lon"],
)
a[...] = temp
a.attrs.update({"units": "degC"})
b = g3.create_array(
    "salt",
    shape=salt.shape,
    dtype="int16",
    chunks=(5, 7),
    compressors=zarr.codecs.GzipCodec(level=5),
    fill_value=-999,
    dimension_names=["lat", "lon"],
)
b[...] = salt
zarr.consolidate_metadata(p3)

for root, _, files in os.walk(out):
    for f in sorted(files):
        path = os.path.join(root, f)
        print(os.path.relpath(path, out), os.path.getsize(path))
