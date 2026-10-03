import numpy as np
import sys
import os
import json
from osgeo import gdal
#from PIL import Image
import lz4.block  # Use the block API
import math
from scipy.ndimage import zoom


# Usage:
#   python script.py <input_file> [subdataset_name]
# Examples:
#   python script.py terrain.grd
#   python script.py data.nc var_name  # when NetCDF contains multiple variables

if len(sys.argv) < 2:
    print("Usage: python script.py <input_file> [subdataset_name]")
    sys.exit(1)

input_path = sys.argv[1]
manual_zoom = None  

base_name, ext = os.path.splitext(input_path)
ext = ext.lower()

# Open dataset depending on extension
if ext == '.grd':
    dataset = gdal.Open(input_path)
elif ext in ('.nc', '.nc4', '.cdf'):
    # For NetCDF, optionally take subdataset name as second argument
   # Try opening as a CF/Grid file.  If there *are* subdatasets and
   # the user supplied one, open it; otherwise just use the root dataset.
   temp_ds = gdal.Open(input_path)
   subds = temp_ds.GetSubDatasets()
   if subds:
        if len(sys.argv) < 3:
            print("Multiple subdatasets found in the NetCDF file:\n")
            for i, (name, desc) in enumerate(subds):
                print(f"  [{i + 1}] {desc}")
            print()
            while True:
                try:
                    choice = int(input(f"Enter the number of the subdataset to use [1-{len(subds)}]: "))
                    if 1 <= choice <= len(subds):
                        selected_name = subds[choice - 1][0]
                        dataset = gdal.Open(selected_name)
                        break
                    else:
                        print(f"Please enter a number between 1 and {len(subds)}.")
                except ValueError:
                    print("Invalid input. Please enter a number.")
        else:
            # Subdataset name was given via command line
            selected_name = f'NETCDF:"{input_path}":{sys.argv[2]}'
            dataset = gdal.Open(selected_name)
   else:
       # no subdatasets → use the file directly as a single-band grid
       dataset = temp_ds
else:
    print("Error: Unsupported file type. Supported: .grd, .nc, .nc4, .cdf")
    sys.exit(1)

if dataset is None:
    print(f"Error: Unable to open {input_path}")
    sys.exit(1)

# Read first band as float32
band = dataset.GetRasterBand(1)

sf = band.GetScale()  
scale = sf if sf is not None else 1.0

off = band.GetOffset()
offset = off if off is not None else 0.0

raw    = band.ReadAsArray().astype(np.float32)
data   = raw * scale + offset

# Compute statistics
stats = band.GetStatistics(False, True)
if stats is None:
    print("Error: Unable to retrieve statistics from band.")
    sys.exit(1)
min_val, max_val, mean_val, std_val = stats
print("Detected statistics:")
print(f"  Minimum: {min_val}")
print(f"  Maximum: {max_val}")
print(f"  Mean:    {mean_val}")
print(f"  StdDev:  {std_val}")

# Georeferencing
gt = dataset.GetGeoTransform()
proj = dataset.GetProjection()

minX = gt[0]
maxY = gt[3]
resX = gt[1]
resY = gt[5]
maxX = minX + data.shape[1] * resX
minY = maxY + data.shape[0] * resY

# Ensure little-endian float32
data = data.astype('<f4')

# Write metadata
metadata = {
    "minX": minX,
    "maxX": maxX,
    "minY": minY,
    "maxY": maxY,
    "resX": resX,
    "resY": resY,
    "width": data.shape[1],
    "height": data.shape[0],
    "Minimum": min_val,
    "Maximum": max_val,
    "Mean": mean_val,
    "StdDev": std_val,
    "projection": proj
}

# -------------- new: full GDAL metadata & headers --------------
# driver info
metadata["driver_short_name"] = dataset.GetDriver().ShortName
metadata["driver_long_name"]  = dataset.GetDriver().LongName
metadata["raster_count"]      = dataset.RasterCount

# all dataset metadata domains
for domain in dataset.GetMetadataDomainList():
    metadata.setdefault("gdal_metadata", {})[domain] = dataset.GetMetadata(domain)

# band‑level metadata
band_meta = band.GetMetadata()
if band_meta:
    metadata["band_metadata"] = band_meta
# ----------------------------------------------------------------

# record any CF scale/offset so the viewer can reconstruct true metres
metadata["scale_factor"]            = scale
metadata["add_offset"]              = offset
# vertical_resolution is just |scale_factor| in metres per unit
metadata["vertical_resolution"]     = abs(scale)

# Prepare tile output
output_folder = f"{base_name}_tile_lz4"
os.makedirs(output_folder, exist_ok=True)
tile_size = 256

# compute highest zoom that doesn’t oversample:
orig_w, orig_h = data.shape[1], data.shape[0]
# Compute "effective resolution" over the full world
deg_span_x = maxX - minX
deg_span_y = maxY - minY

pixels_per_deg_x = orig_w / deg_span_x
pixels_per_deg_y = orig_h / deg_span_y

# compute highest zoom that doesn’t oversample:
tile_size = 256
max_zoom_w = math.ceil(math.log2(orig_w / tile_size)) if orig_w > tile_size else 0
max_zoom_h = math.ceil(math.log2(orig_h / tile_size)) if orig_h > tile_size else 0
max_zoom   = max(0, max(max_zoom_w, max_zoom_h))
metadata["maxZoom"] = max_zoom

if manual_zoom is not None:
    max_zoom = manual_zoom


# now write metadata to disk
meta_file = f"{base_name}_metadata.json"
with open(meta_file, 'w') as m:
    json.dump(metadata, m, indent=4)
print(f"Saved metadata (with maxZoom={max_zoom}): {meta_file}")

# Tile saving function
def save_tile(tile_array, z, x, y):
    # first_val = float(tile_array.flat[0])
    # print(f"Tile z={z}, x={x}, y={y}, first_value={first_val}")
    folder = os.path.join(output_folder, str(z), str(x))
    os.makedirs(folder, exist_ok=True)
    filename = os.path.join(folder, f"{y}.lz4")
    raw = tile_array.astype('<f4').tobytes()
    comp = lz4.block.compress(raw)
    with open(filename, 'wb') as f:
        f.write(comp)

# Generate XYZ tiles

def latlon_to_tileXY(lon, lat, z):
    n = 2 ** z
    tx = int((lon + 180.0) / 360.0 * n)
    ty = int((90.0 - lat) / 180.0 * n)
    return tx, ty

def split_into_xyz(arr, max_zoom):
    orig_h, orig_w = arr.shape

    for z in range(max_zoom + 1):
        print(f"Generating tiles for zoom level: {z}")
        n = 2**z
        mosaic_w = n * tile_size
        mosaic_h = n * tile_size

        if z < max_zoom:
            # Downsample only
            scale = min(1.0,
                        mosaic_w / orig_w,
                        mosaic_h / orig_h)
            sw, sh = int(orig_w * scale), int(orig_h * scale)
            off_x = (mosaic_w - sw) // 2
            off_y = (mosaic_h - sh) // 2

            tx_min = max(0, off_x // tile_size)
            tx_max = min(n-1, (off_x + sw - 1) // tile_size)
            ty_min = max(0, off_y // tile_size)
            ty_max = min(n-1, (off_y + sh - 1) // tile_size)

            for tx in range(tx_min, tx_max+1):
                for ty in range(ty_min, ty_max+1):
                    rows_m = np.arange(ty*tile_size, ty*tile_size + tile_size)
                    cols_m = np.arange(tx*tile_size, tx*tile_size + tile_size)
                    src_rows = np.floor((rows_m - off_y) / scale).astype(int)
                    src_cols = np.floor((cols_m - off_x) / scale).astype(int)
                    np.clip(src_rows, 0, orig_h-1, out=src_rows)
                    np.clip(src_cols, 0, orig_w-1, out=src_cols)
                    tile = arr[src_rows[:,None], src_cols[None,:]]
                    save_tile(tile, z, tx, ty)

        else:
            # Last zoom level → allow upsampling safely
            scale = min(mosaic_w / orig_w, mosaic_h / orig_h)
            sw, sh = int(orig_w * scale), int(orig_h * scale)
            off_x = (mosaic_w - sw) // 2
            off_y = (mosaic_h - sh) // 2

            tx_min = max(0, off_x // tile_size)
            tx_max = min(n - 1, (off_x + sw - 1) // tile_size)
            ty_min = max(0, off_y // tile_size)
            ty_max = min(n - 1, (off_y + sh - 1) // tile_size)

            for tx in range(tx_min, tx_max + 1):
                for ty in range(ty_min, ty_max + 1):
                    rows_m = np.arange(ty*tile_size, ty*tile_size + tile_size)
                    cols_m = np.arange(tx*tile_size, tx*tile_size + tile_size)
                    src_rows = ((rows_m - off_y) / scale).astype(int)
                    src_cols = ((cols_m - off_x) / scale).astype(int)
                    np.clip(src_rows, 0, orig_h - 1, out=src_rows)
                    np.clip(src_cols, 0, orig_w - 1, out=src_cols)
                    tile = arr[src_rows[:,None], src_cols[None,:]]
                    if not np.isnan(tile).all():
                        save_tile(tile, z, tx, ty)

    print("Tiles generated successfully up to max_zoom!")





# Run tiling up to computed max_zoom
split_into_xyz(data, max_zoom)

