#!/usr/bin/env python3
"""
dem_tiles.py - Elevation grids -> PRISM's DEM tile pyramids: a global grid (GEBCO's NetCDF) as a terrain's own pyramid,
regional grids (EMODnet's DTM tiles, an Ifremer survey) as a source of the terrain's mosaic.

PRISM's terrain reads a pyramid of 256 x 256 float32 tiles (little-endian, raw: <out>/{z}/{x}/{y}.bin) on one square
mosaic a level: level z has 2^z x 2^z tiles of 360 / (256 2^z) degrees a pixel, the world's 2:1 band in its middle
rows (rows from 2^z 256 / 4), so pixel (qx, qy)'s centre lies at
    lon = -180 + (qx + 0.5) p,   lat = 90 - (qy - 2^z 256 / 4 + 0.5) p,   p = 360 / (256 2^z)
(GlobeQuadtree levelAffine with no alignment shift; NaN where there is no data). The last level samples the grid at
those centres (bilinear); each coarser level is the mean of the 2 x 2 pixels under it; a grid of whole numbers
(GEBCO's metres) is written in whole numbers (pyramid).

--grid: a global grid (lat, lon; pixel-area cells; longitudes round the world) -> every tile of levels 0..max, and the
pyramid's description (--meta): its grid, statistics, the pyramid block (demPyramid.js), the colour ramp and its range
from --like. Kaveh 2026-11-24 ("Whole app on 2026"): GEBCO 2026 for every example, its tiles beside GEBCO 2024's.

--source: regional grids (north up, longitude / latitude; a .zip holding one) -> a sparse pyramid of levels min..max on
the same grid (Kaveh 2026-11-24, "One surface, finest wins": src/rendering/renderers/demMosaic.js): the tiles where it
has data, NaN elsewhere; the tiles near the limits of its footprint at open sea carry blend weights (<out>/{z}/{x}/
{y}.w, 256 x 256 bytes, weight x 255: 0 at the edge, 1 --ramp pixels of the last level in): where the sea of the base
(--sea, GEBCO) goes on past the sides no other grid continues, more than --coast pixels from its land; never along a
coast or round an island inside it. Inside it, its pixels without data within --ramp pixels of its data where the
terrain's own tiles (--base, read as PRISM reads them under it) draw sea are raised to sea level, their height unknown:
islets, harbour works, strips along coasts (EMODnet's no data is land, its coastline finer than GEBCO's); farther from
its data (lagoons, lakes, polders, the Dead Sea) the base's (footprint_edges, source_top). <out>/index.json
(prism-tile-index/v1: per level the tiles it has, y x 2^z + x, and `weights`); the description (--meta). Grids that
tile a region side by side (EMODnet's 59, overlapping by 4 or 5 cells) share each overlap at its middle: each fills
the pixels whose centres lie in its own part.

Usage:
  python -I tools/dem_tiles.py --grid D:/PRISM_Bathymetry/gebco_2026/GEBCO_2026.nc --out data/GEBCO_2026_tile \
      --meta data/GEBCO_2026_metadata.json --like data/GEBCO_2024_metadata.json
  python -I tools/dem_tiles.py --source "D:/PRISM_Bathymetry/downloads/emodnet_2024/*.msl.zip" \
      --min 6 --max 11 --sea D:/PRISM_Bathymetry/gebco_2026/GEBCO_2026.nc --base data/GEBCO_2026_tile \
      --out data/EMODnet_2024_tile --meta data/EMODnet_2024_metadata.json --name "EMODnet DTM 2024" \
      --resolution "1/16 arc-minute (~115 m)"
  python -I tools/dem_tiles.py --source D:/PRISM_Bathymetry/downloads/ifremer/rov3g_liguria/93327_5m.dtm.nc --survey       --min 10 --max 15 --sea D:/PRISM_Bathymetry/gebco_2026/GEBCO_2026.nc --out data/Ifremer_LigurianShelf_5m_tile       --meta data/Ifremer_LigurianShelf_5m_metadata.json --name "Ligurian shelf 5 m (ROV3G, 2021)" --resolution "5 m"
      (an Ifremer survey: its NetCDF's `elevation` variable, --var; its gaps unsurveyed sea, blended, none raised)
  --rows 200:202   (--grid) only those tile rows of the last level (a check; no coarser level, no metadata)

License: MIT
"""

import argparse
import glob
import json
import math
import os
import sys
import time
import zipfile

import numpy as np

TILE = 256


def band(z):
    """A level's mosaic side and its data band's first and past-last row (the square mosaic's centred rows)"""
    mosaic = TILE << z
    return mosaic, mosaic // 4, 3 * mosaic // 4


def tile_path(out, z, x, y, ext='.bin'):
    return os.path.join(out, str(z), str(x), f'{y}{ext}')


def write_tile(out, z, x, y, data, ext='.bin', dtype='<f4'):
    folder = os.path.join(out, str(z), str(x))
    os.makedirs(folder, exist_ok=True)
    np.ascontiguousarray(data, dtype=dtype).tofile(os.path.join(folder, f'{y}{ext}'))


def read_tile(out, z, x, y):
    p = tile_path(out, z, x, y)
    return np.fromfile(p, dtype='<f4').reshape(TILE, TILE) if os.path.exists(p) else None


def read_weights(out, z, x, y):
    """A tile's weights 0..1 (none written: 1 where it has data)"""
    p = tile_path(out, z, x, y, '.w')
    return np.fromfile(p, dtype=np.uint8).reshape(TILE, TILE).astype(np.float32) / 255 if os.path.exists(p) else None


def write_row(out, z, ty, rows, whole=False):
    """One tile row of a level (256 x mosaic) as its tiles; `whole`: in whole metres (-0 as 0)"""
    if whole:
        rows = np.round(rows) + np.float32(0)
    for tx in range(rows.shape[1] // TILE):
        write_tile(out, z, tx, ty, rows[:, tx * TILE:(tx + 1) * TILE])


def halve(rows):
    """The mean of each 2 x 2 block (NaN-aware where NaN)"""
    h, w = rows.shape
    blocks = rows.reshape(h // 2, 2, w // 2, 2)
    if np.isnan(blocks).any():
        with np.errstate(invalid='ignore'):
            return np.nanmean(blocks, axis=(1, 3)).astype(np.float32)
    return blocks.mean(axis=(1, 3), dtype=np.float32)


# ---------------------------------------------------------------------------------------------------------------------
# A global grid


class Grid:
    """A global grid of cells (pixel-area: cell (r, k)'s centre at lon0 + (k + 0.5) dx, lat0 + (r + 0.5) dy)"""

    def __init__(self, path, var='elevation'):
        import netCDF4

        self.nc = netCDF4.Dataset(path)
        self.nc.set_auto_maskandscale(False)
        self.var = self.nc.variables[var]
        lat = self.nc.variables['lat'][:]
        lon = self.nc.variables['lon'][:]
        self.rows, self.cols = self.var.shape
        self.dy = float(lat[1] - lat[0])
        self.dx = float(lon[1] - lon[0])
        # Cell edges from the centres
        self.lat0 = float(lat[0]) - self.dy / 2
        self.lon0 = float(lon[0]) - self.dx / 2
        fill = getattr(self.var, '_FillValue', None)
        self.fill = None if fill is None else np.asarray(fill).item()

    def read(self, r0, r1):
        """Rows r0..r1 (inclusive) as float32, fill values NaN"""
        a = np.asarray(self.var[r0:r1 + 1, :]).astype(np.float32)
        if self.fill is not None:
            a[a == self.fill] = np.nan
        return a

    def window(self, r0, r1, k0, k1):
        """Rows r0..r1, columns k0..k1 (inclusive; columns round the world) as float32"""
        if 0 <= k0 and k1 < self.cols:
            a = np.asarray(self.var[r0:r1 + 1, k0:k1 + 1]).astype(np.float32)
        else:
            a = self.read(r0, r1)[:, np.arange(k0, k1 + 1) % self.cols]
        if self.fill is not None:
            a[a == self.fill] = np.nan
        return a

    def nearest(self, lon, lat):
        """The cells under points (degrees; arrays of one shape), nearest"""
        r = np.clip(np.floor((lat - self.lat0) / self.dy).astype(np.int64), 0, self.rows - 1)
        k = np.floor((lon - self.lon0) / self.dx).astype(np.int64) % self.cols
        lo, hi = int(r.min()), int(r.max())
        src = self.read(lo, hi)
        return src[r - lo, k]

    def statistics(self, step=1000):
        lo, hi, n, s, ss = np.inf, -np.inf, 0, 0.0, 0.0
        for r in range(0, self.rows, step):
            a = self.read(r, min(self.rows, r + step) - 1)
            v = a[np.isfinite(a)].astype(np.float64)
            if v.size:
                lo, hi = min(lo, v.min()), max(hi, v.max())
                n += v.size
                s += v.sum()
                ss += (v * v).sum()
        mean = s / n
        return {'Minimum': lo, 'Maximum': hi, 'Mean': mean, 'StdDev': float(np.sqrt(max(0.0, ss / n - mean * mean)))}


def top_rows(grid, z, ty, cols_k):
    """Tile row ty of the last level z: the grid sampled at its pixels' centres (bilinear)"""
    mosaic, first, _ = band(z)
    p = 360.0 / mosaic
    qy = ty * TILE + np.arange(TILE)
    lat = 90.0 - (qy - first + 0.5) * p
    r = (lat - grid.lat0) / grid.dy - 0.5
    r = np.clip(r, 0, grid.rows - 1)
    r0 = np.floor(r).astype(np.int64)
    r1 = np.minimum(r0 + 1, grid.rows - 1)
    fr = (r - r0).astype(np.float32)
    lo, hi = int(min(r0.min(), r1.min())), int(max(r0.max(), r1.max()))
    src = grid.read(lo, hi)
    k0, k1, fk = cols_k
    out = np.empty((TILE, mosaic), dtype=np.float32)
    for i in range(TILE):
        a = src[r0[i] - lo]
        b = src[r1[i] - lo]
        ra = a[k0] + (a[k1] - a[k0]) * fk
        rb = b[k0] + (b[k1] - b[k0]) * fk
        out[i] = ra + (rb - ra) * fr[i]
    return out


def columns(grid, z):
    """The grid's two columns under each pixel of the last level and the weight of the second (round the world)"""
    mosaic = TILE << z
    p = 360.0 / mosaic
    lon = -180.0 + (np.arange(mosaic) + 0.5) * p
    k = (lon - grid.lon0) / grid.dx - 0.5
    k0 = np.floor(k).astype(np.int64)
    fk = (k - k0).astype(np.float32)
    return k0 % grid.cols, (k0 + 1) % grid.cols, fk


def pyramid(grid, out, top, rows=None, log=print):
    """
    Every level 0..top: the last sampled, each coarser the mean of the one above, written tile row by tile row. A grid
    of whole numbers (GEBCO's int16 metres) is written in whole metres, its own precision, the means taken before: the
    fractions bilinear sampling and means add are below what it holds, and whole-number float32 tiles compress to about
    half (gzip on the way out: L5 86% -> 41%, a visitor's first view as GEBCO 2024's; Kaveh 2026-11-25, "Whole metres")
    """
    whole = np.issubdtype(grid.var.dtype, np.integer)
    cols_k = columns(grid, top)
    _, first, past = band(top)
    t0, t1 = first // TILE, past // TILE
    if rows:
        t0, t1 = max(t0, rows[0]), min(t1, rows[1])
    # Per level the rows waiting to fill a tile row
    pending = {z: [] for z in range(top)}
    # Level 2's band whole (levels 1 and 0 from it, their band mid-tile)
    level2 = []
    start = time.time()
    for ty in range(t0, t1):
        rows_z = top_rows(grid, top, ty, cols_k)
        write_row(out, top, ty, rows_z, whole)
        if rows:
            continue
        z, ty_z = top, ty
        while z > 2:
            half = halve(rows_z)
            z -= 1
            pending[z].append(half)
            if (ty_z % 2) == 0:
                break
            rows_z = np.concatenate(pending[z], axis=0)
            pending[z] = []
            ty_z //= 2
            write_row(out, z, ty_z, rows_z, whole)
            if z == 2:
                level2.append(rows_z)
        done = ty - t0 + 1
        if done % 16 == 0 or ty == t1 - 1:
            spent = time.time() - start
            log(f'level {top} row {ty} ({done}/{t1 - t0}) {spent:.0f} s, ~{spent / done * (t1 - t0 - done):.0f} s left')
    if rows:
        return
    # Levels 1 and 0: level 2's band (512 rows of 1024) halved, NaN above and below it in their square mosaics
    rows_z = np.concatenate(level2, axis=0)
    for z in (1, 0):
        rows_z = halve(rows_z)
        mosaic, first, past = band(z)
        square = np.full((mosaic, mosaic), np.nan, dtype=np.float32)
        square[first:past] = rows_z
        for ty in range(mosaic // TILE):
            write_row(out, z, ty, square[ty * TILE:(ty + 1) * TILE], whole)


def pyramid_block(out, zmin, zmax, start=None):
    return {
        'tileFolder': os.path.basename(os.path.normpath(out)),
        'tileSize': TILE,
        'zoom': {'min': zmin, 'start': zmin if start is None else start, 'max': zmax},
        'formats': {'bin': [zmin, zmax], 'lz4': None},
        'alignment': {'x': 0, 'y': 0},
        'wrapLon': True,
        'unit': 'm',
        'noData': 'NaN',
    }


def grid_metadata(grid, stats, out, top, like):
    md = {}
    if like:
        with open(like, encoding='utf-8') as f:
            md = json.load(f)
    width = int(round(360.0 / grid.dx))
    height = int(round(180.0 / abs(grid.dy)))
    md.update({
        'minX': -180.0,
        'maxX': 180.0,
        'minY': -90.0,
        'maxY': 90.0,
        'resX': 360.0 / width,
        'resY': -180.0 / height,
        'width': width,
        'height': height,
        **stats,
        'maxZoom': top,
    })
    md.pop('gdal_metadata', None)
    band_md = md.get('band_metadata') or {}
    for key in ('STATISTICS_MAXIMUM', 'STATISTICS_MEAN', 'STATISTICS_MINIMUM', 'STATISTICS_STDDEV'):
        band_md.pop(key, None)
    md['source_attributes'] = {k: str(grid.nc.getncattr(k)) for k in grid.nc.ncattrs()}
    md['pyramid'] = pyramid_block(out, 0, top, 3)
    return md


# ---------------------------------------------------------------------------------------------------------------------
# Regional grids: a mosaic's source


def variable_path(path, var='elevation'):
    """The path rasterio opens for a grid: a container of several (NetCDF: Globe's .dtm.nc, EMODnet's HR grids) its
    variable `var`, else the path itself"""
    import rasterio

    with rasterio.open(path) as ds:
        subs = list(ds.subdatasets or [])
    if not subs:
        return path
    named = [d for d in subs if d.rsplit(':', 1)[-1] == var]
    if not named:
        raise SystemExit(f'{path}: no variable {var} among {[d.rsplit(":", 1)[-1] for d in subs]}')
    return named[0]


def raster_paths(patterns):
    """Each pattern's files; a .zip as the raster it holds (zip://path!name)"""
    out = []
    for pattern in patterns:
        for path in sorted(glob.glob(pattern)):
            if path.lower().endswith('.zip'):
                with zipfile.ZipFile(path) as z:
                    names = [n for n in z.namelist() if n.lower().endswith(('.asc', '.tif', '.tiff', '.nc', '.grd'))]
                if not names:
                    raise SystemExit(f'{path}: no raster inside')
                out.append(f'zip://{os.path.abspath(path)}!{names[0]}')
            else:
                out.append(path)
    return out


class Raster:
    """
    A north-up longitude / latitude grid read whole: cell (r, k)'s centre at x0 + (k + 0.5) dx, y0 - (r + 0.5) dy. A
    projected grid (UTM, Lambert 93...) is redrawn on longitude / latitude at its own resolution first (bilinear); its
    values times `scale` plus `offset` (depths given positive down: scale -1; another vertical datum: its offset, m).
    """

    def __init__(self, path, scale=1.0, offset=0.0, var='elevation', nodata=None):
        import rasterio

        with rasterio.open(variable_path(path, var)) as ds:
            t = ds.transform
            if t.b != 0 or t.d != 0:
                raise SystemExit(f'{path}: a rotated grid')
            a = ds.read(1).astype(np.float32)
            if ds.nodata is not None:
                a[a == np.float32(ds.nodata)] = np.nan
            # Another fill value it holds (La Baule's LiDAR: 0 beside its declared -999), before any redrawing
            if nodata is not None:
                a[a == np.float32(nodata)] = np.nan
            if ds.crs and not ds.crs.is_geographic:
                a, t = self._geographic(ds, a)
            elif t.e > 0:
                # South up: turned north up
                a = a[::-1].copy()
                t = rasterio.Affine(t.a, 0, t.c, 0, -t.e, t.f + t.e * ds.height)
        if scale != 1.0 or offset != 0.0:
            a = a * np.float32(scale) + np.float32(offset)
        self.a = a
        self.path = path
        self.x0, self.y0, self.dx, self.dy = t.c, t.f, t.a, -t.e
        self.rows, self.cols = self.a.shape

    @staticmethod
    def _geographic(ds, a):
        """A projected grid redrawn on longitude / latitude, its cells about as fine as its own (bilinear)"""
        from rasterio.warp import Resampling, calculate_default_transform, reproject

        t, w, h = calculate_default_transform(ds.crs, 'EPSG:4326', ds.width, ds.height, *ds.bounds)
        out = np.full((h, w), np.nan, dtype=np.float32)
        reproject(a, out, src_transform=ds.transform, src_crs=ds.crs, dst_transform=t, dst_crs='EPSG:4326',
                  resampling=Resampling.bilinear, src_nodata=np.nan, dst_nodata=np.nan)
        print(f'  {ds.crs} -> longitude / latitude: {w} x {h} cells of {t.a * 3600:.3f}"')
        return out, t

    def sample(self, lon, lat, values=None):
        """Bilinear at points (the grid's values, else `values` on its cells), from the valid cells around each (at least
        half the weight; else NaN)"""
        v = self.a if values is None else values
        k = (lon - self.x0) / self.dx - 0.5
        r = (self.y0 - lat) / self.dy - 0.5
        k0 = np.floor(k).astype(np.int64)
        r0 = np.floor(r).astype(np.int64)
        fk = (k - k0).astype(np.float32)
        fr = (r - r0).astype(np.float32)
        total = np.zeros(np.broadcast(lon, lat).shape, dtype=np.float32)
        weight = np.zeros_like(total)
        for dr, dk, w in ((0, 0, (1 - fr) * (1 - fk)), (0, 1, (1 - fr) * fk), (1, 0, fr * (1 - fk)), (1, 1, fr * fk)):
            rr = np.clip(r0 + dr, 0, self.rows - 1)
            kk = np.clip(k0 + dk, 0, self.cols - 1)
            c = v[rr, kk]
            ok = np.isfinite(c)
            total += np.where(ok, c * w, 0)
            weight += np.where(ok, w, 0)
        with np.errstate(invalid='ignore', divide='ignore'):
            return np.where(weight >= 0.5, total / weight, np.nan).astype(np.float32)


def smoothstep(t):
    t = np.clip(t, 0, 1)
    return t * t * (3 - 2 * t)


def footprint_edges(raster, sea, ramp_cells, coast_cells, open_sides, survey=False):
    """
    Where the raster's data ends against the base's sea (sea: a Grid, GEBCO), on its cells: (weights, near); None each
    when there is none.
    weights: 0 at the edge of its data where the open sea goes on past its footprint, 1 ramp_cells in. Edges: its cells
    without data reached from past its sides with no neighbour grid (open_sides: 'w', 'e', 's', 'n') through cells
    without data the base draws under sea level, more than coast_cells from the base's land: its footprint's limits at
    sea (EMODnet's at 36°W, 15°N, 43°E, round the Caribbean), never a coast or an island inside it. A survey
    (`survey`: an Ifremer cruise's grid; its pixels without data unsurveyed, not land): every edge of its data over the
    base's sea, its gaps too, and no `near` (none raised).
    near: its cells inside its footprint (not so reached) within ramp_cells of its data (Chebyshev, its data cells too):
    where its pixels without data are islets, harbour works, strips along coasts its finer coastline gives the land
    (EMODnet: no data = land) that the base, too coarse to have them, may draw as sea (source_top raises those pixels to
    sea level). Farther in (a lagoon, a lake, a polder, the Dead Sea) the base's.
    """
    from scipy import ndimage

    pad = int(math.ceil(ramp_cells)) + 1
    pw = pad if 'w' in open_sides else 0
    pe = pad if 'e' in open_sides else 0
    ps = pad if 's' in open_sides else 0
    pn = pad if 'n' in open_sides else 0
    have = np.isfinite(raster.a)
    if have.all() and not open_sides:
        return None, None
    missing = np.pad(~have, ((pn, ps), (pw, pe)), constant_values=True)
    rows, cols = missing.shape
    lon = raster.x0 + (np.arange(cols) - pw + 0.5) * raster.dx
    lat = raster.y0 - (np.arange(rows) - pn + 0.5) * raster.dy
    # The base's land and each cell's distance from it, on the base's own (coarser) cells round the raster
    g = sea
    gr0 = int(np.clip(np.floor((lat.min() - g.lat0) / g.dy) - 4, 0, g.rows - 1))
    gr1 = int(np.clip(np.floor((lat.max() - g.lat0) / g.dy) + 4, 0, g.rows - 1))
    gk0 = int(np.floor((lon.min() - g.lon0) / g.dx) - 4)
    gk1 = int(np.floor((lon.max() - g.lon0) / g.dx) + 4)
    window = g.window(gr0, gr1, gk0, gk1)
    land = ~(window < 0)
    if land.all():
        return None, None
    # In the raster's cells (the base's cells are coarser): 0 on its land
    to_cells = g.dx / raster.dx
    from_land = ndimage.distance_transform_edt(~land) * to_cells
    gr = np.clip(np.floor((lat - g.lat0) / g.dy).astype(np.int64) - gr0, 0, window.shape[0] - 1)
    gk = np.clip(np.floor((lon - g.lon0) / g.dx).astype(np.int64) - gk0, 0, window.shape[1] - 1)
    # No data of its own where the base has sea (wet), and that sea far from the base's land (far)
    wet = np.zeros_like(missing)
    far = np.zeros_like(missing)
    for r0 in range(0, rows, 2048):
        r1 = min(rows, r0 + 2048)
        d = from_land[gr[r0:r1, None], gk[None, :]]
        wet[r0:r1] = missing[r0:r1] & (d > 0)
        far[r0:r1] = missing[r0:r1] & (d > coast_cells)
    del missing
    # Outside its footprint: the base's sea reached from past its open sides (a survey: all its unsurveyed sea)
    outside = wet.copy() if survey else np.zeros_like(wet)
    if open_sides and not survey:
        ring = np.zeros_like(wet)
        ring[:pn] = True
        ring[rows - ps:] = True
        ring[:, :pw] = True
        ring[:, cols - pe:] = True
        labels, _ = ndimage.label(wet)
        ids = np.unique(labels[ring & wet])
        ids = ids[ids > 0]
        if ids.size:
            outside = np.isin(labels, ids)
        del labels, ring
    weights = None
    edge = far & outside
    if edge.any():
        d = ndimage.distance_transform_edt(~edge)[pn:rows - ps, pw:cols - pe]
        w = smoothstep(d / ramp_cells).astype(np.float32)
        del d
        if not (w[have] >= 0.999).all():
            weights = w
    del edge, far, wet
    # Inside it: within ramp_cells of its data (its data cells too: a pixel on one may sample none, at its edge)
    if survey:
        return weights, None
    near = ~outside[pn:rows - ps, pw:cols - pe]
    del outside
    near &= ndimage.binary_dilation(have, structure=np.ones((3, 3), dtype=bool), iterations=int(math.ceil(ramp_cells)))
    return weights, (None if have.all() else near)


def extent(path, var='elevation'):
    """A grid's box (degrees: west, east, south, north) from its header (a projected one's, redrawn)"""
    import rasterio
    from rasterio.warp import transform_bounds

    with rasterio.open(variable_path(path, var)) as ds:
        b = ds.bounds
        if ds.crs and not ds.crs.is_geographic:
            # transform_bounds answers (west, south, east, north)
            w, s, e, n = transform_bounds(ds.crs, 'EPSG:4326', *b)
            return (w, e, s, n)
        return (b.left, b.right, min(b.bottom, b.top), max(b.bottom, b.top))


def parts_of(extents):
    """
    Per grid its part (west, east, south, north) and the sides no other grid continues: grids side by side that overlap
    (EMODnet's by 4 or 5 cells; or touch) share the overlap at its middle; a side without a neighbour is its own edge
    """
    eps = 1e-9
    out = []
    for i, (w, e, s, n) in enumerate(extents):
        part = [w, e, s, n]
        sides = set('wesn')
        for j, (w2, e2, s2, n2) in enumerate(extents):
            if i == j:
                continue
            rows = min(n, n2) - max(s, s2) > 0.5 * min(n - s, n2 - s2)
            cols = min(e, e2) - max(w, w2) > 0.5 * min(e - w, e2 - w2)
            if rows and w < w2 <= e + eps and e < e2:
                part[1] = min(part[1], (e + w2) / 2)
                sides.discard('e')
            if rows and w2 < w <= e2 + eps and e2 < e:
                part[0] = max(part[0], (w + e2) / 2)
                sides.discard('w')
            if cols and s < s2 <= n + eps and n < n2:
                part[3] = min(part[3], (n + s2) / 2)
                sides.discard('n')
            if cols and s2 < s <= n2 + eps and n2 < n:
                part[2] = max(part[2], (s + n2) / 2)
                sides.discard('s')
        # Nothing past a pole
        if n >= 90 - 1e-6:
            sides.discard('n')
        if s <= -90 + 1e-6:
            sides.discard('s')
        out.append((tuple(part), sides))
    return out


def read_from(parent, up, x, y):
    """Tile (x, y)'s pixels read from its ancestor `up` levels above, as PRISM reads a parent (demMosaic.js readFrom:
    bilinear between its texels' centres, clamped to its own edge texels)"""
    if up == 0:
        return parent.copy()
    k = 1 << up

    def lerp(offset):
        X = np.clip((offset * TILE + np.arange(TILE) + 0.5) / k, 0.5, TILE - 0.5)
        a = np.minimum(TILE - 1, np.floor(X - 0.5)).astype(np.int64)
        return a, np.minimum(TILE - 1, a + 1), (X - 0.5 - a).astype(np.float32)

    c0, c1, fx = lerp(x & (k - 1))
    r0, r1, fy = lerp(y & (k - 1))
    top = parent[r0][:, c0] + (parent[r0][:, c1] - parent[r0][:, c0]) * fx
    bottom = parent[r1][:, c0] + (parent[r1][:, c1] - parent[r1][:, c0]) * fx
    return top + (bottom - top) * fy[:, None]


class BasePyramid:
    """The terrain's own pyramid (GEBCO's tiles) as PRISM reads it under a source: its own tiles to its last level,
    past it its ancestor's (read_from)"""

    def __init__(self, folder, last):
        self.folder, self.last = folder, last
        self.parents = {}

    def heights(self, z, x, y):
        up = max(0, z - self.last)
        key = (z - up, x >> up, y >> up)
        if key not in self.parents:
            if len(self.parents) > 64:
                self.parents.clear()
            self.parents[key] = read_tile(self.folder, *key)
        parent = self.parents[key]
        return None if parent is None else read_from(parent, up, x, y)


def source_top(raster, part, out, top, weights, written, near=None, base=None, log=print):
    """
    Its part's pixels of the last level: heights (and weights) merged into the tiles (the other grids' pixels kept).
    Its pixels without data near its data (near: on its cells, footprint_edges) the base (a BasePyramid) draws under sea
    level: at sea level (their count returned).
    """
    mosaic, first, _ = band(top)
    p = 360.0 / mosaic
    w_, e_, s_, n_ = part
    # Pixel centres in [west, east) x (south, north]
    qx0 = math.ceil((w_ + 180) / p - 0.5)
    qx1 = math.ceil((e_ + 180) / p - 0.5) - 1
    qy0 = math.ceil((90 - n_) / p + first - 0.5)
    qy1 = math.ceil((90 - s_) / p + first - 0.5) - 1
    if qx1 < qx0 or qy1 < qy0:
        return 0
    raised = 0
    lon = -180.0 + (np.arange(qx0, qx1 + 1) + 0.5) * p
    for ty in range(qy0 // TILE, qy1 // TILE + 1):
        rows = np.arange(max(qy0, ty * TILE), min(qy1, ty * TILE + TILE - 1) + 1)
        r_at = rows - ty * TILE
        lat = 90.0 - (rows - first + 0.5) * p
        la, lo = np.meshgrid(lat, lon, indexing='ij')
        h = raster.sample(lo, la)
        wt = raster.sample(lo, la, weights) if weights is not None else None
        # Its pixels without data near its data (the cell under each)
        low = None
        if near is not None and base is not None:
            k = np.floor((lo - raster.x0) / raster.dx).astype(np.int64)
            r = np.floor((raster.y0 - la) / raster.dy).astype(np.int64)
            inside = (k >= 0) & (k < raster.cols) & (r >= 0) & (r < raster.rows)
            low = np.zeros(h.shape, dtype=bool)
            low[inside] = near[r[inside], k[inside]]
            low &= ~np.isfinite(h)
            del k, r, inside
        for tx in range(qx0 // TILE, qx1 // TILE + 1):
            c0 = max(qx0, tx * TILE)
            c1 = min(qx1, tx * TILE + TILE - 1)
            block = h[:, c0 - qx0:c1 - qx0 + 1]
            if low is not None:
                lb = low[:, c0 - qx0:c1 - qx0 + 1]
                if lb.any():
                    b = base.heights(top, tx, ty)
                    if b is not None:
                        sea_px = lb & (b[r_at[0]:r_at[-1] + 1, c0 - tx * TILE:c1 - tx * TILE + 1] < 0)
                        block[sea_px] = 0.0
                        raised += int(sea_px.sum())
            if not np.isfinite(block).any():
                continue
            tile = read_tile(out, top, tx, ty)
            if tile is None:
                tile = np.full((TILE, TILE), np.nan, dtype=np.float32)
            sub = tile[r_at[0]:r_at[-1] + 1, c0 - tx * TILE:c1 - tx * TILE + 1]
            fill = np.isfinite(block)
            sub[fill] = block[fill]
            write_tile(out, top, tx, ty, tile)
            written.add((tx, ty))
            if wt is not None or os.path.exists(tile_path(out, top, tx, ty, '.w')):
                wtile = read_weights(out, top, tx, ty)
                if wtile is None:
                    wtile = np.ones((TILE, TILE), dtype=np.float32)
                wsub = wtile[r_at[0]:r_at[-1] + 1, c0 - tx * TILE:c1 - tx * TILE + 1]
                wb = wt[:, c0 - qx0:c1 - qx0 + 1] if wt is not None else np.ones_like(block)
                wsub[fill] = np.nan_to_num(wb[fill], nan=0.0)
                wtile[~np.isfinite(tile)] = 0
                wpath = tile_path(out, top, tx, ty, '.w')
                if (wtile[np.isfinite(tile)] >= 0.999).all():
                    if os.path.exists(wpath):
                        os.remove(wpath)
                else:
                    write_tile(out, top, tx, ty, np.round(wtile * 255), '.w', np.uint8)
    return raised


def source_coarser(out, top, zmin, tiles, log=print):
    """Levels top - 1 .. zmin: each pixel the mean of the 2 x 2 under it, its weight their weights' (none: 0)"""
    have = {top: set(tiles)}
    for z in range(top - 1, zmin - 1, -1):
        parents = {(x >> 1, y >> 1) for (x, y) in have[z + 1]}
        have[z] = set()
        for (px, py) in parents:
            heights = np.full((2 * TILE, 2 * TILE), np.nan, dtype=np.float32)
            weights = np.zeros((2 * TILE, 2 * TILE), dtype=np.float32)
            for dy in (0, 1):
                for dx in (0, 1):
                    cx, cy = 2 * px + dx, 2 * py + dy
                    if (cx, cy) not in have[z + 1]:
                        continue
                    h = read_tile(out, z + 1, cx, cy)
                    w = read_weights(out, z + 1, cx, cy)
                    if w is None:
                        w = np.isfinite(h).astype(np.float32)
                    heights[dy * TILE:(dy + 1) * TILE, dx * TILE:(dx + 1) * TILE] = h
                    weights[dy * TILE:(dy + 1) * TILE, dx * TILE:(dx + 1) * TILE] = np.where(np.isfinite(h), w, 0)
            h2 = halve(heights)
            w2 = weights.reshape(TILE, 2, TILE, 2).mean(axis=(1, 3))
            if not np.isfinite(h2).any():
                continue
            write_tile(out, z, px, py, h2)
            have[z].add((px, py))
            w2[~np.isfinite(h2)] = 0
            if (w2[np.isfinite(h2)] < 0.999).any():
                write_tile(out, z, px, py, np.round(w2 * 255), '.w', np.uint8)
        log(f'level {z}: {len(have[z])} tiles')
    return have


def source_pyramid(args):
    paths = raster_paths(args.source)
    if not paths:
        raise SystemExit('no source grid found')
    print(f'{len(paths)} grids')
    sea = Grid(args.sea) if args.sea else None
    base = BasePyramid(args.base, args.base_max) if args.base else None
    top, zmin = args.max, args.min
    os.makedirs(args.out, exist_ok=True)
    # The grids' parts, and which of their sides no other grid continues (their boxes from their headers)
    parts = parts_of([extent(path, args.var) for path in paths])
    written = set()
    stats = {'Minimum': math.inf, 'Maximum': -math.inf}
    bounds = [math.inf, -math.inf, math.inf, -math.inf]
    p_top = 360.0 / (TILE << top)
    start = time.time()
    only = [t for t in (args.only or '').split(',') if t]
    for i, path in enumerate(paths):
        if only and not any(os.path.basename(path.split('!')[0]).startswith(t) for t in only):
            continue
        r = Raster(path, args.scale, args.offset, args.var, args.nodata)
        v = r.a[np.isfinite(r.a)]
        if not v.size:
            continue
        stats['Minimum'] = min(stats['Minimum'], float(v.min()))
        stats['Maximum'] = max(stats['Maximum'], float(v.max()))
        part, sides = parts[i]
        bounds = [min(bounds[0], part[0]), max(bounds[1], part[1]), min(bounds[2], part[2]), max(bounds[3], part[3])]
        ramp_cells = args.ramp * p_top / r.dx
        coast_cells = args.coast * p_top / r.dx
        if args.survey:
            sides = set('wesn')
        weights, near = (
            footprint_edges(r, sea, ramp_cells, coast_cells, sides, args.survey) if sea else (None, None)
        )
        raised = source_top(r, part, args.out, top, weights, written, near, base)
        print(f'{i + 1}/{len(paths)} {os.path.basename(path)}: {len(written)} tiles, {time.time() - start:.0f} s'
              f'{" (edge weights)" if weights is not None else ""}'
              f'{f" ({raised} pixels of land raised to sea level)" if raised else ""}', flush=True)
        del r, weights, near
    have = source_coarser(args.out, top, zmin, written)
    index = {'format': 'prism-tile-index/v1', 'zooms': {}, 'weights': {}}
    for z in range(zmin, top + 1):
        index['zooms'][str(z)] = sorted(y * (1 << z) + x for (x, y) in have[z])
        index['weights'][str(z)] = sorted(y * (1 << z) + x for (x, y) in have[z]
                                          if os.path.exists(tile_path(args.out, z, x, y, '.w')))
    with open(os.path.join(args.out, 'index.json'), 'w', encoding='utf-8', newline='\n') as f:
        json.dump(index, f, separators=(',', ':'))
    if args.meta:
        md = {
            'name': args.name or os.path.basename(os.path.normpath(args.out)),
            'minX': -180.0,
            'maxX': 180.0,
            'minY': -90.0,
            'maxY': 90.0,
            'resX': 360.0 / (TILE << top),
            'resY': -360.0 / (TILE << top),
            'width': TILE << top,
            'height': (TILE << top) // 2,
            'bounds': {'west': bounds[0], 'east': bounds[1], 'south': bounds[2], 'north': bounds[3]},
            'resolution': args.resolution,
            **stats,
            'maxZoom': top,
            'pyramid': pyramid_block(args.out, zmin, top),
            'sources': [os.path.basename(p.split('!')[0]) for p in paths],
        }
        with open(args.meta, 'w', encoding='utf-8', newline='\n') as f:
            json.dump(md, f, indent=4)
            f.write('\n')
        print(f'wrote {args.meta}')
    print(f'done: {sum(len(v) for v in have.values())} tiles in {time.time() - start:.0f} s')


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument('--grid', help='global NetCDF grid (lat, lon ascending; pixel-area cells)')
    ap.add_argument('--source', nargs='+', help='regional grids (paths or patterns; .zip holding one)')
    ap.add_argument('--var', default='elevation')
    ap.add_argument('--out', required=True, help='tile folder')
    ap.add_argument('--max', type=int, default=9, help='last level (GEBCO 15": 9; EMODnet 3.75": 11)')
    ap.add_argument('--min', type=int, default=0, help='(--source) first level')
    ap.add_argument('--sea', help='(--source) the base grid (GEBCO NetCDF): where the open sea is past its edges')
    ap.add_argument('--base', help="(--source) the terrain's own tile folder (GEBCO's): its sea under the source's land "
                    'near its data raised to sea level')
    ap.add_argument('--base-max', type=int, default=9, help="(--source) the terrain's own last level")
    ap.add_argument('--ramp', type=float, default=16, help='(--source) blend ramp, pixels of the last level')
    ap.add_argument('--coast', type=float, default=8, help='(--source) no ramp within this many pixels of land')
    ap.add_argument('--survey', action='store_true', help="(--source) a survey's grid (Ifremer's): its pixels without "
                    'data unsurveyed, not land: blended into the base at every edge over its sea, none raised')
    ap.add_argument('--scale', type=float, default=1.0, help='(--source) values times this (depths positive down: -1)')
    ap.add_argument('--offset', type=float, default=0.0, help='(--source) plus this, m (another vertical datum)')
    ap.add_argument('--nodata', type=float, help='(--source) a value read as no data besides the declared one')
    ap.add_argument('--name', help='(--source) its name in the description')
    ap.add_argument('--resolution', help='(--source) its resolution as Data Info shows it')
    ap.add_argument('--meta', help='the pyramid description to write')
    ap.add_argument('--like', help='(--grid) a description to take the colour ramp and its range from')
    ap.add_argument('--rows', help='(--grid) only these tile rows of the last level, a:b (a check)')
    ap.add_argument('--only', help='(--source) only the grids whose file names start so, a,b (a check; their parts and '
                    'open sides from every grid)')
    args = ap.parse_args()
    if args.source:
        source_pyramid(args)
        return
    if not args.grid:
        raise SystemExit('--grid or --source')
    grid = Grid(args.grid, args.var)
    print(f'{args.grid}: {grid.cols} x {grid.rows}, cells {grid.dx * 3600:.3f}" from {grid.lon0}, {grid.lat0}')
    rows = tuple(int(v) for v in args.rows.split(':')) if args.rows else None
    pyramid(grid, args.out, args.max, rows)
    if rows or not args.meta:
        return
    stats = grid.statistics()
    print('statistics', stats)
    md = grid_metadata(grid, stats, args.out, args.max, args.like)
    with open(args.meta, 'w', encoding='utf-8', newline='\n') as f:
        json.dump(md, f, indent=4)
        f.write('\n')
    print(f'wrote {args.meta}')


if __name__ == '__main__':
    sys.exit(main())
