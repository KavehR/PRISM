#!/usr/bin/env python3
"""
netcdf_fixtures.py — Write the small NetCDF test files of tests/fixtures/netcdf/.

The files are written by the netCDF library itself (netCDF4-python), so the
tests check PRISM's readers against the reference writer; the codecs it
cannot write here by h5netcdf with hdf5plugin. Each value follows a formula
the tests recompute:

  grid_classic.nc    CDF-1: time (unlimited, 3) × depth 4 × lat 5 × lon 7;
                     temp = t*1000 + z*100 + y*10 + x (float, one fill cell),
                     sst = raw t*100 + y*10 + x (short packed: × 0.01 + 20,
                     one fill cell), mask = (y*7 + x) % 3 (byte, no record)
  grid_offset64.nc   CDF-2: lat 4 (north first) × lon 5 (0–360);
                     elevation = -(y*100 + x) (double)
  onerec_short.nc    CDF-1: one record variable of shorts (records unpadded):
                     v = t*10 + x; flags = bytes -1, -2, 5 with _Unsigned
  grid_cdf5.nc       CDF-5: time (int64 s), counts = 4e9 + t*100 + y*10 + x
                     (uint), level (ushort), an int64 global attribute
  streaming.nc       grid_classic.nc with numrecs set to STREAMING (0xFFFFFFFF)
  bigrecord.nc       CDF-1: records over 64 KiB (time [5, 7] + 70000 bytes of
                     zeros, big[1, 69999] = 9): a time axis whose values lie
                     a record apart
  axes_cases.nc      CDF-1, what an import places or refuses: glob (lat 2 ×
                     lon 45..315, a global grid on 0–360) = y*10 + x; pacific
                     (lon 170..190, across 180°); upper (pressure levels);
                     table (no latitude/longitude); stamped (a time axis
                     without units) = t*100 + y*10 + x

  nc4/               NetCDF-4 (HDF5) twins of grid_classic, grid_offset64,
                     onerec_short, grid_cdf5 and axes_cases: the same
                     dimensions, variables, attributes and values, chunked
                     and compressed (zlib + shuffle; counts with szip)
  nc4/features.nc    groups (forecast/wind on forecast/step), a dimension
                     without values (nv), big-endian be = y*10 + x + 0.5,
                     int64 count = 4e9 + t*100 + y*10 + x, a scalar crs = 7,
                     strings, band = y*10 + b (named as a dimension it is not
                     the coordinate of), wind = s*100 + y*10 + x
  nc4/codecs.nc      (h5netcdf) z_<codec> = y*100 + x under gzip, lzf, zstd,
                     bzip2, blosc, blosc2, lz4, bitshuffle, zfp (reversible)
                     and sz3 (lossy; PRISM has no decoder for it)
  nc4/chunks.nc      grid: 100 × 200 random shorts (seed 1) in 20 × 20 chunks
  nc4/plain.h5       (h5py) HDF5 without netCDF dimensions: grid = y*10 + x
                     (3 × 4 floats), square = 0..3 (2 × 2 shorts)

The NetCDF-4 files carry their writers' versions (_NCProperties), so they
change when those libraries do; the NetCDF-3 ones do not.

Usage:
    pip install netCDF4 h5netcdf hdf5plugin
    python tools/netcdf_fixtures.py
"""

import os

import h5netcdf
import h5py
import hdf5plugin
import numpy as np
from netCDF4 import Dataset

OUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'tests', 'fixtures', 'netcdf')
OUT4 = os.path.join(OUT, 'nc4')


def packed(nc4, **chunking):
    """zlib + shuffle (and the chunking given) in NetCDF-4; nothing in NetCDF-3"""
    return dict(compression='zlib', shuffle=True, **chunking) if nc4 else {}


def grid_classic(path, nc4=False):
    with Dataset(path, 'w', format='NETCDF4' if nc4 else 'NETCDF3_CLASSIC') as nc:
        nc.title = 'PRISM NetCDF-3 test grid'
        nc.Conventions = 'CF-1.8'
        nc.version = np.int32(3)
        nc.createDimension('time', None)
        nc.createDimension('depth', 4)
        nc.createDimension('lat', 5)
        nc.createDimension('lon', 7)

        time = nc.createVariable('time', 'f8', ('time',))
        time.units = 'days since 2020-01-01 00:00:00'
        time.standard_name = 'time'
        depth = nc.createVariable('depth', 'f4', ('depth',))
        depth.units = 'm'
        depth.positive = 'down'
        depth.standard_name = 'depth'
        lat = nc.createVariable('lat', 'f4', ('lat',))
        lat.units = 'degrees_north'
        lon = nc.createVariable('lon', 'f4', ('lon',))
        lon.units = 'degrees_east'

        temp = nc.createVariable(
            'temp',
            'f4',
            ('time', 'depth', 'lat', 'lon'),
            fill_value=np.float32(-999),
            **packed(nc4, chunksizes=(1, 2, 3, 4)),
        )
        temp.units = 'degC'
        temp.long_name = 'Sea water temperature'
        temp.valid_range = np.array([-500, 5000], dtype='f4')
        sst = nc.createVariable('sst', 'i2', ('time', 'lat', 'lon'), fill_value=np.int16(-32767), **packed(nc4))
        sst.scale_factor = np.float32(0.01)
        sst.add_offset = np.float32(20)
        sst.units = 'degC'
        mask = nc.createVariable('mask', 'i1', ('lat', 'lon'), **packed(nc4))
        for v in (temp, sst, mask):
            v.set_auto_maskandscale(False)

        t, z, y, x = np.meshgrid(np.arange(3), np.arange(4), np.arange(5), np.arange(7), indexing='ij')
        values = (t * 1000 + z * 100 + y * 10 + x).astype('f4')
        values[1, 2, 3, 4] = -999
        raw = (t[:, 0] * 100 + y[:, 0] * 10 + x[:, 0]).astype('i2')
        raw[2, 0, 0] = -32767

        time[:] = [0, 1.5, 31]
        depth[:] = [0, 10, 50, 200]
        lat[:] = [30, 31, 32, 33, 34]
        lon[:] = np.arange(-6, 1)
        temp[:] = values
        sst[:] = raw
        mask[:] = ((y[0, 0] * 7 + x[0, 0]) % 3).astype('i1')


def grid_offset64(path, nc4=False):
    with Dataset(path, 'w', format='NETCDF4' if nc4 else 'NETCDF3_64BIT_OFFSET') as nc:
        nc.title = 'PRISM NetCDF-3 64-bit offset test grid'
        nc.createDimension('lat', 4)
        nc.createDimension('lon', 5)
        lat = nc.createVariable('lat', 'f8', ('lat',))
        lat.units = 'degrees_north'
        lon = nc.createVariable('lon', 'f8', ('lon',))
        lon.units = 'degrees_east'
        elevation = nc.createVariable('elevation', 'f8', ('lat', 'lon'), **packed(nc4))
        elevation.units = 'm'
        lat[:] = [44, 43, 42, 41]
        lon[:] = [350, 352, 354, 356, 358]
        y, x = np.meshgrid(np.arange(4), np.arange(5), indexing='ij')
        elevation[:] = -(y * 100 + x)


def onerec_short(path, nc4=False):
    with Dataset(path, 'w', format='NETCDF4' if nc4 else 'NETCDF3_CLASSIC') as nc:
        nc.createDimension('time', None)
        nc.createDimension('x', 3)
        xs = nc.createVariable('x', 'i4', ('x',))
        flags = nc.createVariable('flags', 'i1', ('x',))
        v = nc.createVariable('v', 'i2', ('time', 'x'), **packed(nc4))
        for var in (flags, v):
            var.set_auto_maskandscale(False)
        xs[:] = [0, 1, 2]
        flags[:] = np.array([-1, -2, 5], dtype='i1')
        flags.setncattr('_Unsigned', 'true')
        t, x = np.meshgrid(np.arange(4), np.arange(3), indexing='ij')
        v[:] = (t * 10 + x).astype('i2')


def grid_cdf5(path, nc4=False):
    with Dataset(path, 'w', format='NETCDF4' if nc4 else 'NETCDF3_64BIT_DATA') as nc:
        nc.big = np.int64(5_000_000_000)
        nc.createDimension('time', None)
        nc.createDimension('y', 3)
        nc.createDimension('x', 2)
        time = nc.createVariable('time', 'i8', ('time',))
        time.units = 'seconds since 1970-01-01'
        level = nc.createVariable('level', 'u2', ('y',))
        szip = dict(compression='szip', szip_coding='nn', szip_pixels_per_block=4, chunksizes=(2, 3, 2))
        counts = nc.createVariable('counts', 'u4', ('time', 'y', 'x'), **(szip if nc4 else {}))
        for var in (level, counts):
            var.set_auto_maskandscale(False)
        time[:] = [1_600_000_000, 1_600_003_600]
        level[:] = np.array([60000, 1, 2], dtype='u2')
        t, y, x = np.meshgrid(np.arange(2), np.arange(3), np.arange(2), indexing='ij')
        counts[:] = (4_000_000_000 + t * 100 + y * 10 + x).astype('u4')


def bigrecord(path):
    with Dataset(path, 'w', format='NETCDF3_CLASSIC') as nc:
        nc.createDimension('time', None)
        nc.createDimension('x', 70000)
        time = nc.createVariable('time', 'f8', ('time',))
        big = nc.createVariable('big', 'i1', ('time', 'x'))
        big.set_auto_maskandscale(False)
        time[:] = [5, 7]
        values = np.zeros((2, 70000), dtype='i1')
        values[1, 69999] = 9
        big[:] = values


def axes_cases(path, nc4=False):
    with Dataset(path, 'w', format='NETCDF4' if nc4 else 'NETCDF3_CLASSIC') as nc:
        for name, size in (('t', 2), ('plev', 3), ('lat', 2), ('lon', 4), ('lon_pac', 5), ('n', 2)):
            nc.createDimension(name, size)
        t = nc.createVariable('t', 'f4', ('t',))
        t.axis = 'T'
        plev = nc.createVariable('plev', 'f4', ('plev',))
        plev.units = 'hPa'
        plev.standard_name = 'air_pressure'
        lat = nc.createVariable('lat', 'f4', ('lat',))
        lat.units = 'degrees_north'
        lon = nc.createVariable('lon', 'f4', ('lon',))
        lon.units = 'degrees_east'
        lon_pac = nc.createVariable('lon_pac', 'f4', ('lon_pac',))
        lon_pac.units = 'degrees_east'
        t[:] = [0, 1]
        plev[:] = [1000, 850, 500]
        lat[:] = [-45, 45]
        lon[:] = [45, 135, 225, 315]
        lon_pac[:] = [170, 175, 180, 185, 190]

        y, x = np.meshgrid(np.arange(2), np.arange(4), indexing='ij')
        data = lambda name, dims: nc.createVariable(name, 'f4', dims, **packed(nc4))
        data('glob', ('lat', 'lon'))[:] = y * 10 + x
        data('pacific', ('lat', 'lon_pac'))[:] = np.zeros((2, 5))
        data('upper', ('plev', 'lat', 'lon'))[:] = np.zeros((3, 2, 4))
        data('table', ('plev', 'n'))[:] = np.zeros((3, 2))
        tt, ty, tx = np.meshgrid(np.arange(2), np.arange(2), np.arange(4), indexing='ij')
        data('stamped', ('t', 'lat', 'lon'))[:] = tt * 100 + ty * 10 + tx


def streaming(src, path):
    data = bytearray(open(src, 'rb').read())
    data[4:8] = b'\xff\xff\xff\xff'  # numrecs: STREAMING
    with open(path, 'wb') as f:
        f.write(data)


def features(path):
    with Dataset(path, 'w', format='NETCDF4') as nc:
        nc.title = 'PRISM NetCDF-4 features'
        nc.setncattr_string('keywords', ['ocean', 'test'])
        nc.comment = ''
        nc.big = np.int64(5_000_000_000)
        for name, size in (('time', None), ('lat', 3), ('lon', 4), ('nv', 2), ('band', 2)):
            nc.createDimension(name, size)
        time = nc.createVariable('time', 'f8', ('time',))
        time.units = 'hours since 2021-06-01 00:00:00'
        lat = nc.createVariable('lat', 'f4', ('lat',))
        lat.units = 'degrees_north'
        lat.bounds = 'lat_bnds'
        lon = nc.createVariable('lon', 'f4', ('lon',))
        lon.units = 'degrees_east'
        lat_bnds = nc.createVariable('lat_bnds', 'f4', ('lat', 'nv'))
        be = nc.createVariable('be', '>f8', ('lat', 'lon'), endian='big')
        count = nc.createVariable('count', 'i8', ('time', 'lat', 'lon'))
        crs = nc.createVariable('crs', 'i4')
        crs.grid_mapping_name = 'latitude_longitude'
        label = nc.createVariable('label', str, ('nv',))
        band = nc.createVariable('band', 'f4', ('lat', 'band'))
        forecast = nc.createGroup('forecast')
        forecast.createDimension('step', 2)
        wind = forecast.createVariable('wind', 'f4', ('step', 'lat', 'lon'))
        wind.units = 'm s-1'
        wind.long_name = 'Wind speed'

        time[:] = [0, 6]
        lat[:] = [10, 11, 12]
        lon[:] = [20, 21, 22, 23]
        lat_bnds[:] = np.stack([lat[:] - 0.5, lat[:] + 0.5], axis=1)
        y, x = np.meshgrid(np.arange(3), np.arange(4), indexing='ij')
        be[:] = y * 10 + x + 0.5
        t, ty, tx = np.meshgrid(np.arange(2), np.arange(3), np.arange(4), indexing='ij')
        count[:] = (4_000_000_000 + t * 100 + ty * 10 + tx).astype('i8')
        crs.assignValue(7)
        label[0] = 'alpha'
        label[1] = 'beta'
        by, bb = np.meshgrid(np.arange(3), np.arange(2), indexing='ij')
        band[:] = by * 10 + bb
        wind[:] = t * 100 + ty * 10 + tx


def codecs(path):
    y, x = np.meshgrid(np.arange(20), np.arange(30), indexing='ij')
    values = (y * 100 + x).astype('f4')
    filters = (
        ('gzip', dict(compression='gzip', shuffle=True)),
        ('lzf', dict(compression='lzf')),
        ('zstd', dict(hdf5plugin.Zstd())),
        ('bzip2', dict(hdf5plugin.BZip2())),
        ('blosc', dict(hdf5plugin.Blosc(cname='lz4'))),
        ('blosc2', dict(hdf5plugin.Blosc2())),
        ('lz4', dict(hdf5plugin.LZ4())),
        ('bitshuffle', dict(hdf5plugin.Bitshuffle())),
        ('zfp', dict(hdf5plugin.Zfp(reversible=True))),
        ('sz3', dict(hdf5plugin.SZ3(absolute=0.5))),
    )
    with h5netcdf.File(path, 'w') as f:
        f.attrs['title'] = 'PRISM NetCDF-4 codecs'
        f.dimensions = {'lat': 20, 'lon': 30}
        lat = f.create_variable('lat', ('lat',), 'f4')
        lat.attrs['units'] = 'degrees_north'
        lat[:] = 30 + 0.5 * np.arange(20)
        lon = f.create_variable('lon', ('lon',), 'f4')
        lon.attrs['units'] = 'degrees_east'
        lon[:] = 0.5 * np.arange(30)
        for name, kw in filters:
            f.create_variable(f'z_{name}', ('lat', 'lon'), 'f4', chunks=(10, 10), **kw)[:] = values


def chunks(path):
    with Dataset(path, 'w', format='NETCDF4') as nc:
        nc.createDimension('lat', 100)
        nc.createDimension('lon', 200)
        lat = nc.createVariable('lat', 'f4', ('lat',))
        lat.units = 'degrees_north'
        lon = nc.createVariable('lon', 'f4', ('lon',))
        lon.units = 'degrees_east'
        grid = nc.createVariable('grid', 'i2', ('lat', 'lon'), compression='zlib', chunksizes=(20, 20))
        lat[:] = np.arange(100) * 0.5 - 24.75
        lon[:] = np.arange(200) * 0.5 + 0.25
        grid[:] = np.random.RandomState(1).randint(-30000, 30000, (100, 200)).astype('i2')


def plain(path):
    with h5py.File(path, 'w') as f:
        f.attrs['title'] = 'plain HDF5'
        y, x = np.meshgrid(np.arange(3), np.arange(4), indexing='ij')
        f.create_dataset('grid', data=(y * 10 + x).astype('f4'))
        f.create_dataset('square', data=np.arange(4, dtype='i2').reshape(2, 2))


def main():
    os.makedirs(OUT4, exist_ok=True)
    out = lambda name: os.path.join(OUT, name)
    out4 = lambda name: os.path.join(OUT4, name)
    grid_classic(out('grid_classic.nc'))
    grid_offset64(out('grid_offset64.nc'))
    onerec_short(out('onerec_short.nc'))
    grid_cdf5(out('grid_cdf5.nc'))
    streaming(out('grid_classic.nc'), out('streaming.nc'))
    bigrecord(out('bigrecord.nc'))
    axes_cases(out('axes_cases.nc'))
    for twin in (grid_classic, grid_offset64, onerec_short, grid_cdf5, axes_cases):
        twin(out4(f'{twin.__name__}.nc'), nc4=True)
    features(out4('features.nc'))
    codecs(out4('codecs.nc'))
    chunks(out4('chunks.nc'))
    plain(out4('plain.h5'))
    for folder in (OUT, OUT4):
        for name in sorted(os.listdir(folder)):
            path = os.path.join(folder, name)
            if os.path.isfile(path):
                print(f'{os.path.getsize(path):8d} B  {os.path.relpath(path, OUT)}')


if __name__ == '__main__':
    main()
