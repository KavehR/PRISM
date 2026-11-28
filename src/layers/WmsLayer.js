/**
 * WmsLayer.js - Layer of an OGC WMS overlay dataset. Server-rendered map
 * tiles go on the renderer's own plane / sphere segment or, draped, into the
 * reference terrain's overlay (no mesh of its own), following the role to
 * whichever DEM holds it: on the plane its tile composite, on the globe one
 * image of its box at the terrain's globe level, raised with the relief
 * (Kaveh, globe-drape pass). The terrain takes the shown draped layers
 * stacked (C6 tsunami example, phase 2; before it, the highest one alone):
 * one shown paints it as it always did; several are drawn into one image,
 * plane and globe, bottom to top in Outliner order (the latest made above
 * among equals), each at its opacity (DrapeStack). A picture imported from a
 * file (the dataset's local data) takes the server's place; draped, the
 * terrain keeps its colours around it and under its clear pixels ([5/8]); so
 * does a transparent tile pyramid of PRISM's data (wmsMetadata.tiles: a path
 * with {z}, {x}, {y} on the overlay grid; tileIndex: the tiles it has;
 * maxZoom: its deepest level; transparent). Shown layers that all come in
 * tiles (one to four: Blue Marble, the tsunami Depth colours, tiled WMS
 * servers) are read tile by tile in the terrain's shader instead of a picture
 * (DrapeTiles.js, Kaveh 2026-11-14 "per-tile drape"): on a plane drawn from
 * the terrain's GPU tile atlas, and on the globe ("Globe too, after the
 * plane"). Its colours (Gradient Editor, Kaveh 2026-11-28 "Server Bitmap"):
 * its server's, or recoloured on another ramp by its legend's scale wherever
 * it is drawn (pictureColours.js: the shaders' rc; a stack's pictures each
 * through a small WebGL canvas, pictureRecolourer.js).
 */
import * as THREE from 'three';
import { WMSOverlayRenderer } from '../rendering/renderers/WMSOverlayRenderer.js';
import { readTileGrid } from '../rendering/renderers/tileGrid.js';
import { drapeAtlasFor } from '../rendering/DrapeAtlas.js';
import { recolourOnGpu } from '../rendering/pictureRecolourer.js';
import { DrapeTiles, DRAPE_MAX_LAYERS } from './DrapeTiles.js';
import { PictureColours } from './pictureColours.js';
import { datasetBBox, datasetOpacity } from './common.js';
import { GlobeBoxClip, grownRadius } from './grownGlobe.js';
import { GLOBE_R } from '../utils/CoordinateTransforms.js';
import { dataUrl } from '../utils/appUrls.js';
import { createLogger } from '../utils/Logger.js';

const log = createLogger('WmsLayer');

const TILE_INDEX_FORMAT = 'prism-tile-index/v1';

/**
 * A draped layer's composite a side: twice the terrain's auto plane, so its
 * tiles are one level finer than the terrain's (Kaveh 2026-11-13, "GEBCO's
 * plus 1"). 64 MB of canvas; the terrain's widest planes (8192) hold one
 * level coarser instead (a per-tile drape will lift that limit).
 */
export const DRAPE_CANVAS_SIZE = 4096;

/** The draped layers, in the order they were made */
const draped = new Set();

/**
 * The draped layers shown on a terrain renderer, bottom to top: render order
 * (the Outliner's), the latest made above among equals.
 */
function stackOf(dem) {
    const made = [...draped];
    return made
        .filter((layer) => layer._dem === dem && layer.shown)
        .sort((a, b) => a.root.renderOrder - b.root.renderOrder || made.indexOf(a) - made.indexOf(b));
}

/** Each terrain renderer's stack, while several draped layers show on it */
const stacks = new WeakMap();

/** Each terrain renderer's draped tiles, while it reads its shown draped layers tile by tile */
const tiledOn = new WeakMap();

/** Whether a layer's images come as tiles of the overlay grid: not a picture, not a WMTS layer's whole images. */
function inTiles(layer) {
    const r = layer.renderer;
    return !!r.tileMode && !r.picture && !r.wmts;
}

/**
 * Whether a terrain renderer reads draped tiles in a projection: its plane while drawn from its GPU tile atlas,
 * its globe always (the whole sphere's shader, its patch: the plane's atlas shader, or its quadtree: each point at
 * its own level, Kaveh 2026-11-21), its quadtree laid flat on the plane (phase 5); an atlas of colours made.
 * @param {Object} dem
 * @param {string} [mode] - 'planar' | 'spherical' (default: the one it shows)
 */
function readsTiles(dem, mode = dem?.projection) {
    if (typeof dem?.setDrapeTiles !== 'function') return false;
    const quadtree = !!dem.drawsQuadtree?.(mode);
    const sphere = mode === 'spherical' && !quadtree && !dem.drawsPatch?.(mode);
    const reads =
        quadtree ||
        (sphere
            ? !!dem.sphereMaterial?.uniforms?.drapeCount
            : !!dem._atlasMaterial && dem.planeMaterial === dem._atlasMaterial);
    return reads && !!drapeAtlasFor(dem._webgl);
}

/** The shown layers a terrain reads tile by tile in a projection (one to four, all tiled), else null. */
function tiledStack(dem, shown, mode) {
    return shown.length && shown.length <= DRAPE_MAX_LAYERS && shown.every(inTiles) && readsTiles(dem, mode)
        ? shown
        : null;
}

/**
 * Give a terrain renderer's overlays (plane and globe) to the draped layers
 * shown on it: one alone paints them, several are stacked, none leaves the
 * terrain bare. Read tile by tile in the projection shown (`mode`: the
 * terrain's, or the one a switch goes to), they take no picture.
 */
function repaint(dem, mode) {
    if (!dem) return;
    const shown = stackOf(dem);
    const perTile = tiledStack(dem, shown, mode);
    for (const layer of draped) if (layer._dem === dem) layer.renderer.perTile = !!perTile?.includes(layer);
    // The terrain's one picture recoloured in its shader when one layer alone paints it (tiles: per layer; a stack's
    // image: each layer's as it goes in, DrapeStack)
    dem.setOverlayRecolour?.(!perTile && shown.length === 1 ? shown[0].colours.recolour() : null);
    if (perTile) {
        let tiles = tiledOn.get(dem);
        if (!tiles) tiledOn.set(dem, (tiles = new DrapeTiles(dem, { reads: readsTiles, onLost: () => repaint(dem) })));
        // No picture, plane or globe (a stack's canvases freed): the terrain's shaders read the tiles
        stacks.get(dem)?.dispose();
        stacks.delete(dem);
        dem.setOverlayTexture(null);
        dem.setGlobeOverlay(null);
        tiles.show(perTile);
        return;
    }
    tiledOn.get(dem)?.dispose();
    tiledOn.delete(dem);
    if (shown.length > 1) {
        let stack = stacks.get(dem);
        if (!stack) stacks.set(dem, (stack = new DrapeStack(dem)));
        stack.draw(shown);
        return;
    }
    stacks.get(dem)?.dispose();
    stacks.delete(dem);
    if (shown.length === 1) {
        shown[0]._publish();
    } else {
        dem.setOverlayTexture(null);
        dem.setGlobeOverlay(null);
    }
}

/**
 * Several draped layers shown on one terrain renderer: their latest images
 * drawn into one, plane and globe, bottom to top, each at its opacity; black
 * under the bottom one, as one opaque layer alone, unless it is transparent
 * (the terrain then keeps its colours under the clear pixels). The terrain
 * still takes one overlay.
 */
class DrapeStack {
    constructor(dem) {
        this.dem = dem;
        this.plane = new StackImage(true); // rows from the south, as the plane's composites
        this.globe = new StackImage(false); // north up, as the globe's images
    }

    /** Both images from the layers' latest, then each layer's own for the current view (each arrival redraws). */
    draw(shown) {
        this.drawPlane(shown);
        this.drawGlobe(shown);
        for (const layer of shown) layer._refreshOwn();
    }

    drawPlane(shown) {
        const out = this.plane.draw(
            shown.map((l) => ({
                image: l.renderer._compositeTexture?.image,
                box: l.renderer._compositeBounds,
                opacity: l._drapeOpacity(),
                clear: l.renderer.transparent,
                recolour: l.colours.stacked,
            }))
        );
        if (out) this.dem.setOverlayTexture(out.texture, 1.0, out.box, out.keepGround);
        else this.dem.setOverlayTexture(null);
    }

    drawGlobe(shown) {
        const out = this.globe.draw(
            shown.map((l) => ({
                image: l.renderer._globeTexture?.image,
                box: l.renderer._globeBox,
                opacity: l._drapeOpacity(),
                clear: l.renderer.transparent,
                recolour: l.colours.stacked,
            }))
        );
        if (out) this.dem.setGlobeOverlay(out.texture, 1.0, out.box, out.keepGround);
        else this.dem.setGlobeOverlay(null);
    }

    dispose() {
        this.plane.dispose();
        this.globe.dispose();
    }
}

/** One stacked image: a canvas and its texture, at the size of the bottom image drawn. */
class StackImage {
    /** @param {boolean} southUp - Rows from the south (the plane's composites), else north up (the globe's) */
    constructor(southUp) {
        this.southUp = southUp;
        this.canvas = null;
        this.texture = null;
    }

    /**
     * @param {{image: HTMLCanvasElement|undefined, box: Object|undefined, opacity: number, clear: boolean,
     *   recolour: Object|null}[]} parts - The layers' images and boxes (degrees), bottom to top; a layer recoloured
     *   on another ramp, its scale's lookup and ramp (PictureColours.cpu)
     * @returns {{texture: THREE.CanvasTexture, box: Object, keepGround: boolean}|null} Null while none has an image
     */
    draw(parts) {
        const live = parts.filter((p) => p.image?.width > 0 && p.box);
        if (!live.length) return null;
        const frame = live[0].box;
        const w = live[0].image.width;
        const h = live[0].image.height;
        if (!this.canvas || this.canvas.width !== w || this.canvas.height !== h) {
            this.texture?.dispose();
            this.canvas = document.createElement('canvas');
            this.canvas.width = w;
            this.canvas.height = h;
            this.texture = new THREE.CanvasTexture(this.canvas);
            this.texture.minFilter = THREE.LinearFilter;
            this.texture.magFilter = THREE.LinearFilter;
            this.texture.generateMipmaps = false;
            // The terrain's shader takes the bytes as drawn, as the layers' own images
            this.texture.colorSpace = THREE.NoColorSpace;
            if (this.southUp) this.texture.flipY = false;
        }
        const ctx = this.canvas.getContext('2d');
        // Under the bottom layer: black, as one opaque layer alone; clear under a transparent one
        const keepGround = !!parts[0].clear;
        ctx.globalAlpha = 1;
        ctx.clearRect(0, 0, w, h);
        if (!keepGround) {
            ctx.fillStyle = '#000000';
            ctx.fillRect(0, 0, w, h);
        }
        const sx = w / (frame.east - frame.west);
        const sy = h / (frame.north - frame.south);
        for (const p of live) {
            if (!(p.opacity > 0)) continue;
            ctx.globalAlpha = Math.min(1, p.opacity);
            const x = (p.box.west - frame.west) * sx;
            const y = this.southUp ? (p.box.south - frame.south) * sy : (frame.north - p.box.north) * sy;
            const image = p.recolour ? this._recoloured(p.image, p.recolour) : p.image;
            ctx.drawImage(image, x, y, (p.box.east - p.box.west) * sx, (p.box.north - p.box.south) * sy);
        }
        ctx.globalAlpha = 1;
        this.texture.needsUpdate = true;
        return { texture: this.texture, box: { ...frame }, keepGround };
    }

    /**
     * A layer's image recoloured on its ramp (the stack is one picture to the terrain: each layer's goes in
     * recoloured, on the GPU: pictureRecolourer.js); as drawn without WebGL2
     */
    _recoloured(image, recolour) {
        return recolourOnGpu(image, recolour) ?? image;
    }

    dispose() {
        this.texture?.dispose();
        this.texture = null;
        this.canvas = null;
    }
}

/** A tile pyramid's path for one tile. */
function tilePath(template, z, x, y) {
    return template.replace('{z}', z).replace('{x}', x).replace('{y}', y);
}

/**
 * A tile pyramid's index (prism-tile-index/v1: `zooms`, by level, the ids
 * y × 2^z + x of the tiles it has).
 * @returns {Promise<(z: number, x: number, y: number) => boolean>} Whether it has that tile
 */
async function readTileIndex(path) {
    const res = await fetch(dataUrl(path), { cache: 'no-cache' });
    if (!res.ok) throw new Error(`${path}: HTTP ${res.status}`);
    const index = await res.json();
    if (index.format !== TILE_INDEX_FORMAT) throw new Error(`${path} is not a ${TILE_INDEX_FORMAT} file`);
    const zooms = new Map(Object.entries(index.zooms || {}).map(([z, ids]) => [Number(z), new Set(ids)]));
    return (z, x, y) => zooms.get(z)?.has(y * 2 ** z + x) ?? false;
}

/**
 * @param {Object} dataset
 * @param {Object} host - LayerList host; `terrain` (Terrain.js) a draped overlay paints on
 */
export function createWmsLayer(dataset, host) {
    return new WmsLayer(dataset, host);
}

class WmsLayer {
    constructor(dataset, host) {
        const wm = dataset.wmsMetadata || {};
        this.dataset = dataset;
        this.shown = true;
        this._opacity = datasetOpacity(dataset, 1.0);
        this._disposed = false;
        this.root = new THREE.Group(); // carries the render order
        this.root.name = `wms-layer:${dataset.id}`;
        // Drawn after the terrain (1) and its depth clear (2) until the Outliner orders it
        this.root.renderOrder = 100;
        host.scene.add(this.root);
        this.scene = host.scene;
        this._mode = host.projection();
        this._clip = new GlobeBoxClip(); // on the globe, its sphere segment only inside the data viewport box
        this.renderer = new WMSOverlayRenderer(this.root, {
            globeClip: this._clip,
            serverUrl: wm.serverUrl,
            layerName: wm.layerName,
            version: wm.version || '1.3.0',
            bbox: datasetBBox(dataset),
            formats: wm.formats || [],
            activeStyle: wm.activeStyle || '',
            activeTime: wm.activeTime || '',
            activeElevation: wm.activeElevation || '',
            opacity: this._opacity,
            projection: host.projection(),
            tileMode: !!wm.tileMode,
            yPosition: 0,
            // CMEMS overlays: GetMap authenticates through credentialManager.
            authContext: dataset.dataSource?.authContext || null,
            // A WMTS layer (Copernicus Marine): images drawn from its tiles
            wmts: wm.wmts || null,
            // A picture imported from a file (GeoTIFF): drawn whole, nothing fetched
            picture: dataset._localData?.picture ?? null,
            // A tile pyramid of PRISM's data, read from the data home when the install has no copy
            tileUrl: wm.tiles ? (z, x, y) => dataUrl(tilePath(wm.tiles, z, x, y)) : null,
            maxZoom: wm.maxZoom,
            transparent: !!wm.transparent,
        });
        this.host = host;
        // Its colours in the Gradient Editor (Kaveh 2026-11-28, "Server Bitmap"): its server's, or recoloured on a ramp
        // by its legend's scale (else its brightness) wherever it is drawn
        this.colours = new PictureColours(dataset, {
            style: () => this.renderer.activeStyle,
            changed: (what) => this._coloursChanged(what),
        });
        // Images arrive after the input that asked for them: the idle loop must draw them
        // Drawn: a redraw, frames for as long as its tiles still ease in (DrapeTiles, ms)
        this.renderer.onDrawn = (fading = 0) => host.requestRender?.(2, fading);
        if (this.renderer.picture) this.renderer.onDrawn();
        // Read tile by tile on its terrain (DrapeTiles): its arrivals and asks go to the terrain's tiles
        this.renderer.onTileArrived = (tile, image) => tiledOn.get(this._dem)?.arrived(this, tile, image);
        this.renderer.onTilesWanted = () => tiledOn.get(this._dem)?.commit();
        // The camera: on the globe the tiles facing it are asked for first
        this._camera = typeof host.camera === 'function' ? host.camera : null;
        // The tiles its pyramid has (wmsMetadata.tileIndex): none asked for before the index is read
        if (wm.tileIndex) {
            this.renderer.tileExists = () => false;
            this.ready = readTileIndex(wm.tileIndex).then(
                (has) => {
                    if (this._disposed) return false;
                    this.renderer.tileExists = has;
                    // Its view did not move, its tiles did: drawn and fetched again
                    if (!this.draped || this.paintsTerrain) this.renderer.tilesKnown();
                    return true;
                },
                (err) => {
                    log.warn(`${dataset.name}: tile index not read (${err.message})`);
                    return false;
                }
            );
        }
        // A tile set kept on another grid (wmsMetadata.tileGrid, its tiles.json: NASA's Blue Marble, Kaveh
        // 2026-11-12 "Our own copy"): none asked for before it is read
        if (wm.tileGrid) {
            this.renderer.tileExists = () => false;
            this.ready = readTileGrid(wm.tileGrid).then(
                (grid) => {
                    if (this._disposed) return false;
                    this.renderer.tileGrid = grid;
                    this.renderer.tileExists = null;
                    if (!this.draped || this.paintsTerrain) this.renderer.tilesKnown();
                    return true;
                },
                (err) => {
                    log.warn(`${dataset.name}: tile set not read (${err.message})`);
                    return false;
                }
            );
        }

        this.draped = !!wm.drapeOnTerrain;
        this._dem = null; // the terrain renderer the overlay is painted on
        this._view = null;
        if (this.draped) {
            const r = this.renderer;
            // Painted on the terrain, plane and globe: no plane or sphere segment of its own
            r.planarMesh.visible = false;
            r.sphereMesh.visible = false;
            this.root.remove(r.planarMesh);
            this.root.remove(r.sphereMesh);
            r.isDrapeMode = true;
            r.canvasSize = DRAPE_CANVAS_SIZE;
            this.terrain = host.terrain ?? null;
            // Live: the terrain's plane under the view at composite time.
            r._getDrapeGeoBounds = () => this.terrain?.bounds() ?? null;
            // On the globe: the terrain's globe level (its Data Resolution level, at most its best)
            r._getGlobeLevel = () => this._dem?.globeLevel() ?? null;
            this._offTerrain = this.terrain?.onChange((what) => this._terrainChanged(what));
            draped.add(this);
            this._paintOn(this.terrain?.layer()?.renderer ?? null);
        }
    }

    /** The terrain renderer this overlay is draped on, or null. */
    get drapeTerrain() {
        return this._dem;
    }

    /**
     * The ramp the Gradient Editor drives (its server's colours, Server Bitmap, or another ramp: PictureColours), as
     * a DEM's
     */
    get gradient() {
        return this.colours;
    }

    /**
     * Its recolouring changed: 'mode' (on, off, its slot), 'ramp' (its ramp's colours: the shared texture has them),
     * 'stops' (its legend read: the editor's Server Bitmap stops). Drawn again where it is drawn: its own plane and
     * sphere segment; draped, the terrain's tiles' or picture's uniforms, or the stack's image.
     */
    _coloursChanged(what) {
        if (this._disposed) return;
        if (what === 'stops') {
            this.host.dataChanged?.(this.dataset.id);
            return;
        }
        const rc = this.colours.recolour();
        this.renderer.setRecolour(rc);
        if (this.draped && this.paintsTerrain) {
            const dem = this._dem;
            const shown = stackOf(dem);
            if (this.renderer.perTile) {
                if (what === 'mode') tiledOn.get(dem)?.remap();
            } else if (shown.length === 1) {
                dem.setOverlayRecolour?.(rc);
            } else {
                const stack = stacks.get(dem);
                stack?.drawPlane(shown);
                stack?.drawGlobe(shown);
            }
        }
        this.renderer.onDrawn?.();
    }

    /** The style drawn changed (Visualization Controls › Rendering › Style): its legend's scale read again */
    styleChanged() {
        this.colours.styleChanged();
    }

    /** The draped tiles its terrain reads it through (DrapeTiles: levels, atlas), or null. */
    get drapeTiles() {
        return (this._dem && this.renderer.perTile && tiledOn.get(this._dem)) || null;
    }

    /** Whether this layer paints its terrain now: shown and draped on it, alone or stacked with others. */
    get paintsTerrain() {
        return !!this._dem && stackOf(this._dem).includes(this);
    }

    /** The overlay opacity its terrain should carry: its own alone; a stack's image has every layer's in it. */
    get terrainOverlayOpacity() {
        return this._dem && stackOf(this._dem).length > 1 ? 1 : this._drapeOpacity();
    }

    /** Paint on another terrain renderer (null: none); the previous one goes to the layers left on it. */
    _paintOn(dem) {
        if (dem === this._dem) return;
        const before = this._dem;
        this._dem = dem;
        this._composited = false;
        // Its images reach the terrain while it shows there: alone, as they are
        // (a transparent one keeps the ground's colours); with others, stacked
        const keepGround = !!this.renderer.transparent;
        this.renderer.onTileComposite = dem
            ? (tex, bounds) => {
                  // A terrain that reads its tiles takes no picture
                  if (this.renderer.perTile) return;
                  const shown = stackOf(dem);
                  if (shown.length === 1 && shown[0] === this) {
                      dem.setOverlayTexture(tex, this._drapeOpacity(), bounds, keepGround);
                  } else if (shown.length > 1 && shown.includes(this)) {
                      stacks.get(dem)?.drawPlane(shown);
                  }
              }
            : null;
        this.renderer.onGlobeComposite = dem
            ? (tex, bounds) => {
                  if (this.renderer.perTile) return;
                  const shown = stackOf(dem);
                  if (shown.length === 1 && shown[0] === this) {
                      dem.setGlobeOverlay(tex, this._drapeOpacity(), bounds, keepGround);
                  } else if (shown.length > 1 && shown.includes(this)) {
                      stacks.get(dem)?.drawGlobe(shown);
                  }
              }
            : null;
        repaint(before);
        if (dem) repaint(dem);
    }

    /**
     * This layer alone paints its terrain now: its last images at once, the
     * plane's composite and the globe's image (no flash of an empty terrain;
     * none yet: the terrain bare), then ones of the current view.
     */
    _publish() {
        const r = this.renderer;
        const keepGround = !!r.transparent;
        if (r._compositeTexture && r._compositeBounds) {
            this._dem.setOverlayTexture(r._compositeTexture, this._drapeOpacity(), r._compositeBounds, keepGround);
        } else {
            this._dem.setOverlayTexture(null);
        }
        if (r._globeTexture && r._globeBox) {
            this._dem.setGlobeOverlay(r._globeTexture, this._drapeOpacity(), r._globeBox, keepGround);
        } else {
            this._dem.setGlobeOverlay(null);
        }
        this._refreshOwn();
    }

    /** Its own images for the current view: the plane's composite (once it has a view), the globe's image. */
    _refreshOwn() {
        if (this._view) this._firstComposite();
        // On the globe: its image at the terrain's globe level
        this.renderer.refreshGlobe();
    }

    /**
     * The role moved: paint on the new holder. The holder drew tiles: read
     * tile by tile, the drape plans again; else on the plane, composite on its
     * new plane; on the globe, its image again if the globe's level changed.
     */
    _terrainChanged(what) {
        if (what === 'holder') {
            this._paintOn(this.terrain.layer()?.renderer ?? null);
            return;
        }
        if (!this.paintsTerrain) return;
        // How its terrain reads them may have changed (its atlas came, a render on the CPU): repainted
        const perTile = !!tiledStack(this._dem, stackOf(this._dem));
        if (perTile !== this.renderer.perTile) {
            repaint(this._dem);
            return;
        }
        // Read tile by tile: the drape plans again for the ground just committed (once for all its layers; on the
        // globe's quadtree only when its nodes changed)
        if (perTile) {
            tiledOn.get(this._dem)?.commit(true);
            return;
        }
        if (this.renderer.projection === 'spherical') {
            this.renderer.refreshGlobe();
            return;
        }
        const bounds = this.terrain.bounds();
        if (bounds) this.renderer.refreshFromDEM(bounds, !!this._dem._isSettled);
    }

    /** First composite now rather than on the terrain's next render. */
    _firstComposite() {
        const bounds = this.terrain.bounds();
        if (!bounds) return;
        this._composited = true;
        this.renderer.refreshFromDEM(bounds);
    }

    _drapeOpacity() {
        return this.shown ? this._opacity : 0;
    }

    /**
     * Whether it is drawn on its terrain's land only (Kaveh 2026-11-24, "On land only": NASA's Blue Marble over land,
     * the sea in the terrain's depth colours): read tile by tile, none where the ground lies under sea level
     * (wmsMetadata.landOnly; a draped picture is drawn everywhere)
     */
    get landOnly() {
        return this.dataset.wmsMetadata?.landOnly === true;
    }

    /** @param {boolean} on - Drawn on land only (Visualization Controls › Rendering › On land only) */
    setLandOnly(on) {
        const wm = (this.dataset.wmsMetadata ??= {});
        if ((wm.landOnly === true) === !!on) return;
        wm.landOnly = !!on;
        // Read tile by tile: the layers' flags and the ground kept under the bottom one in the terrain's uniforms
        this._applyDrapeOpacity();
    }

    /** Re-apply the drape opacity, plane and globe, keeping the images (no tile-fetch flash). */
    _applyDrapeOpacity() {
        const dem = this.drapeTerrain;
        if (!dem || !this.paintsTerrain) return;
        // Read tile by tile: the opacities in the terrain's uniforms
        if (this.renderer.perTile) {
            tiledOn.get(dem)?.remap();
            return;
        }
        const shown = stackOf(dem);
        if (shown.length > 1) {
            const stack = stacks.get(dem);
            stack?.drawPlane(shown);
            stack?.drawGlobe(shown);
        } else {
            dem.setOverlayOpacity(this._drapeOpacity());
        }
    }

    setVisible(visible) {
        this.shown = !!visible;
        // Its own plane and segment (a draped layer has none in the scene)
        this.renderer.setVisible(visible);
        if (!this.draped) {
            this._reclip();
            return;
        }
        repaint(this._dem);
    }

    /**
     * The globe grown k times: its sphere segment's lift divided by k (one radius: the mesh scaled). A draped layer
     * paints the terrain, which grows itself.
     */
    setGrowth(k) {
        this.renderer.sphereMesh?.scale.setScalar(grownRadius(GLOBE_R.wms, k) / GLOBE_R.wms);
    }

    /** The globe's data viewport box: its sphere segment drawn only inside it. */
    setGlobeBox(box) {
        this._clip.set(box, this._mode === 'spherical');
    }

    setProjection(mode) {
        this._mode = mode;
        this._clip.set(this._clip.box, mode === 'spherical');
        this.renderer.setProjection(mode);
        this._reclip();
        if (!this.draped || !this.paintsTerrain) return;
        // Read tile by tile in this projection or not (the plane may draw on the CPU): repainted when that changed
        // (the terrain may switch after this layer: the mode is the one it goes to)
        const dem = this._dem;
        const perTile = !!tiledStack(dem, stackOf(dem), mode);
        if (perTile !== this.renderer.perTile) repaint(dem, mode);
        // The drape plans for this projection; else, on the globe, its image at the terrain's globe level
        else if (perTile) tiledOn.get(dem)?.commit();
        else this.renderer.refreshGlobe();
    }

    /** setVisible / setProjection re-show the plane; re-clip so one out of view stays hidden. */
    _reclip() {
        this.renderer._updatePlanarPlacement();
    }

    setViewport(view) {
        this._view = view;
        this.renderer.setViewport(view.scaleX, view.scaleZ, view.lonMin, view.lonMax, view.latMin, view.latMax);
        if (!this._dem || this._composited || !this.paintsTerrain) return;
        if (this.renderer.perTile) {
            // Read tile by tile: its first view's tiles asked for now, later ones at the terrain's commits
            this._composited = true;
            tiledOn.get(this._dem)?.commit();
        } else {
            this._firstComposite();
        }
    }

    setExaggeration() {}

    setOpacity(opacity) {
        this._opacity = opacity;
        this.renderer.setOpacity(opacity);
        if (this.draped) this._applyDrapeOpacity();
    }

    setRenderOrder(order) {
        this.root.renderOrder = order;
        if (this.draped) repaint(this._dem);
    }

    getBounds() {
        return { ...this.renderer.bbox };
    }

    dispose() {
        this._disposed = true;
        this.colours.dispose();
        this._offTerrain?.();
        draped.delete(this);
        repaint(this._dem);
        this._dem = null;
        this.renderer.dispose();
        this.scene.remove(this.root);
    }
}
