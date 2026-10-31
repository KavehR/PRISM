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
  zstd_v2.zarr   format 2, Zstd: zs (lat 5, lon 7) float32 numcodecs' Zstd =
                 y*7 + x + 0.5; bz (n 8192) float32 Blosc with Zstd = i % 89 / 2
  zstd_v3.zarr   format 3: zs as above, codecs bytes + zstd
  trajectories.zarr  OceanParcels' layout (format 2, Blosc LZ4, one chunk per
                 variable): 4 particles p x 10 hourly records k, released
                 15 July 2020 (time: seconds since 1 July); lon = 10 + p +
                 0.1k, lat = 40 + 0.5p + 0.05k, z (m, down) = 1 + 2k, alive,
                 survival_prob = 1 - 0.05k (p 1: 1 - 0.2k), temperature = 20 +
                 p + 0.1k; no record from k 8 (p 3: from k 6); p 1 dead from k 4
  release_points.csv  their release points (row i: particle i), zones
                 zone_a (p 0, 1) and zone_b (p 2, 3)
  grid_v2.zarr.zip  grid_v2.zarr zipped as zarr-python's ZipStore does: its
                 keys at the zip's root, stored (not compressed)
  trajectories.zarr.zip  trajectories.zarr's folder zipped as a file manager
                 does: under trajectories.zarr/, folder entries, deflated
  grid_v3_zip64.zip  grid_v3.zarr's keys at the root, deflated, with ZIP64
                 records (each entry's, the end's), as a zip over 4 GB or
                 65,535 files has them

Usage: python tools/zarr_fixtures.py   (from the repository's root; the gzip
chunks it writes again differ only by their header's time)
       python tools/zarr_fixtures.py --zips   (the zips alone, from the stores there)
"""
import os
import shutil
import sys
import zipfile

import numcodecs
import numpy as np
import zarr

ZIPS_ONLY = "--zips" in sys.argv
args = [a for a in sys.argv[1:] if a != "--zips"]
out = args[0] if args else os.path.join("tests", "fixtures", "zarr")
os.makedirs(out, exist_ok=True)
STAMP = (2020, 1, 1, 0, 0, 0)  # the zips' entries' time: the same bytes each run


def zip_store(store, name, prefix="", compression=zipfile.ZIP_STORED, zip64=False):
    """A store's files zipped: at the zip's root, or under prefix with its folders' entries;
    zip64: ZIP64 records on its entries and at its end"""
    limits = zipfile.ZIP64_LIMIT, zipfile.ZIP_FILECOUNT_LIMIT
    if zip64:
        zipfile.ZIP64_LIMIT = zipfile.ZIP_FILECOUNT_LIMIT = 0
    try:
        with zipfile.ZipFile(os.path.join(out, name), "w") as z:
            for root, dirs, files in os.walk(store):
                dirs.sort()
                rel = os.path.relpath(root, store).replace(os.sep, "/")
                folder = prefix + ("" if rel == "." else rel + "/")
                if prefix:
                    z.writestr(zipfile.ZipInfo(folder, STAMP), b"")
                for f in sorted(files):
                    info = zipfile.ZipInfo(folder + f, STAMP)
                    info.compress_type = compression
                    with open(os.path.join(root, f), "rb") as src, z.open(info, "w", force_zip64=zip64) as dst:
                        dst.write(src.read())
    finally:
        zipfile.ZIP64_LIMIT, zipfile.ZIP_FILECOUNT_LIMIT = limits


def write_zips():
    zip_store(os.path.join(out, "grid_v2.zarr"), "grid_v2.zarr.zip")
    zip_store(
        os.path.join(out, "trajectories.zarr"), "trajectories.zarr.zip", "trajectories.zarr/", zipfile.ZIP_DEFLATED
    )
    zip_store(os.path.join(out, "grid_v3.zarr"), "grid_v3_zip64.zip", compression=zipfile.ZIP_DEFLATED, zip64=True)


if ZIPS_ONLY:
    write_zips()
    sys.exit()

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

# Zstd, zarr-python 3's default compressor: format 2 alone and inside Blosc, format 3
pz = os.path.join(out, "zstd_v2.zarr")
shutil.rmtree(pz, ignore_errors=True)
gz2 = zarr.open_group(pz, mode="w", zarr_format=2)
for name, data, dims, chunks, compressor in (
    ("zs", (np.arange(35).reshape(5, 7) + 0.5).astype("f4"), ["lat", "lon"], (5, 7), numcodecs.Zstd(level=3)),
    ("bz", (np.arange(8192) % 89 / 2).astype("f4"), ["n"], (6000,), numcodecs.Blosc(cname="zstd", clevel=5, shuffle=numcodecs.Blosc.SHUFFLE)),
):
    a = gz2.create_array(name, shape=data.shape, dtype=data.dtype, chunks=chunks, compressors=compressor)
    a[...] = data
    a.attrs.update({"_ARRAY_DIMENSIONS": dims})
zarr.consolidate_metadata(pz)
pz3 = os.path.join(out, "zstd_v3.zarr")
shutil.rmtree(pz3, ignore_errors=True)
gz3 = zarr.open_group(pz3, mode="w", zarr_format=3)
a = gz3.create_array(
    "zs",
    shape=(5, 7),
    dtype="float32",
    chunks=(5, 7),
    compressors=zarr.codecs.ZstdCodec(level=3),
    dimension_names=["lat", "lon"],
)
a[...] = (np.arange(35).reshape(5, 7) + 0.5).astype("f4")
zarr.consolidate_metadata(pz3)

# Particle trajectories as OceanParcels writes them: arrays over trajectory x obs
pt = os.path.join(out, "trajectories.zarr")
shutil.rmtree(pt, ignore_errors=True)
gt = zarr.open_group(pt, mode="w", zarr_format=2)
gt.attrs.update({"Conventions": "CF-1.6/CF-1.7", "feature_type": "trajectory", "parcels_version": "3.1.4"})
p, k = np.meshgrid(np.arange(4), np.arange(10), indexing="ij")
empty = (k >= 8) | ((p == 3) & (k >= 6))


def track(values):
    values = values.astype("f4")
    values[empty] = np.nan
    return values


time = (1209600 + k * 3600).astype("f8")
time[empty] = np.nan
alive = np.ones((4, 10))
alive[1, 4:] = 0


def traj(name, data, attrs):
    a = gt.create_array(name, shape=data.shape, dtype=data.dtype, chunks=data.shape, compressors=blosc, fill_value=np.nan)
    a[...] = data
    a.attrs.update({"_ARRAY_DIMENSIONS": ["trajectory", "obs"], **attrs})


traj("time", time, {"axis": "T", "standard_name": "time", "units": "seconds since 2020-07-01T00:00:00.000000000"})
traj("lon", track(10 + p + k * 0.1), {"axis": "X", "standard_name": "longitude", "units": "degrees_east"})
traj("lat", track(40 + p * 0.5 + k * 0.05), {"axis": "Y", "standard_name": "latitude", "units": "degrees_north"})
traj("z", track(1 + k * 2.0), {"positive": "down", "standard_name": "depth", "units": "m"})
traj("alive", track(alive), {"standard_name": "alive", "units": "unknown"})
traj("survival_prob", track(1 - k * np.where(p == 1, 0.2, 0.05)), {"standard_name": "survival_prob", "units": "unknown"})
traj("temperature", track(20 + p + k * 0.1), {"standard_name": "temperature", "units": "unknown"})
for name, data in (("trajectory", np.arange(986, 990, dtype="i8")), ("obs", np.arange(10, dtype="i4"))):
    a = gt.create_array(name, shape=data.shape, dtype=data.dtype, chunks=data.shape, compressors=blosc)
    a[...] = data
    a.attrs.update({"_ARRAY_DIMENSIONS": [name]})
zarr.consolidate_metadata(pt)
# Its release points: row i, particle i
with open(os.path.join(out, "release_points.csv"), "w", newline="\n") as f:
    f.write("point_id,latitude,longitude,depth,zone_name,mode\n")
    for i, zone in enumerate(["zone_a", "zone_a", "zone_b", "zone_b"]):
        f.write(f"{i + 1},{40 + i * 0.5},{10 + i},1.02,{zone},forward\n")
write_zips()

for root, _, files in os.walk(out):
    for f in sorted(files):
        path = os.path.join(root, f)
        print(os.path.relpath(path, out), os.path.getsize(path))
