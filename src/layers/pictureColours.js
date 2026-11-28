/**
 * pictureColours.js - A picture layer's colours in the Gradient Editor (Kaveh 2026-11-28, the "Color Ramp" drop-down's
 * "Server Bitmap"): its server's own (Server Bitmap, its legend's colours as stops; by brightness, black to white) or
 * another ramp, each pixel taking the ramp's colour at its place on the server's scale (src/rendering/pictureScale.js).
 * The editor drives it as it drives a DEM's ramp (gradientStops, settings, setGradientStops) and reads its Server
 * Bitmap stops (serverStops); its layer draws it where it draws its pictures (recolour(): the shaders' rc).
 *
 * @license MIT
 */
import { SERVER_BITMAP } from '../utils/colorRamps.js';
import {
    BRIGHTNESS_STOPS,
    SCALE_SLOTS,
    acquireScaleSlot,
    barStops,
    declaredBar,
    legendBar,
    rampBytes,
    readLegendImage,
    releaseScaleSlot,
    scaleLut,
    writeScaleLut,
    writeScaleRamp,
} from '../rendering/pictureScale.js';
import { createLogger } from '../utils/Logger.js';

const log = createLogger('PictureColours');

/** Its scale (pictureScale.js): 0 none (as drawn), 1 its legend's, 2 its brightness */
export const AS_DRAWN = 0;
export const BY_LEGEND = 1;
export const BY_BRIGHTNESS = 2;

const copy = (stops) => stops.map((s) => ({ position: s.position, color: s.color }));

/**
 * The legend a layer reads: the one its data declares (wmsMetadata.legend: PRISM's own tiles), else its style's
 * LegendURL (the style drawn, else its server's first), else none (by brightness)
 * @param {Object} wm - wmsMetadata
 * @param {string} [style] - The style drawn
 * @returns {{key: string, declared?: Object[], url?: string}}
 */
export function legendSource(wm, style = wm?.activeStyle) {
    if (Array.isArray(wm?.legend) && wm.legend.length) return { key: 'declared', declared: wm.legend };
    const styles = wm?.styles ?? [];
    const url = (styles.find((s) => s?.name === style) ?? (style ? null : styles[0]))?.legendUrl;
    return url ? { key: url, url } : { key: 'brightness' };
}

export class PictureColours {
    /**
     * @param {Object} dataset - Its colours: dataset.colorRamp (the editor's choice; `stops`: those it is recoloured
     *   on, a ramp other than Server Bitmap: saved with the choice wherever a project file restores it)
     * @param {{style: () => string, changed: (what: string) => void}} host - The style it draws; told when its
     *   recolouring changed ('mode': on, off, its slot or scale; 'ramp': its ramp's colours only; 'stops': its Server
     *   Bitmap stops, read)
     */
    constructor(dataset, host) {
        this.dataset = dataset;
        this._host = host;
        /** Its scale once read: kind 'legend' | 'declared' | 'brightness', its bar, Server Bitmap stops */
        this.scale = null;
        this._source = null; // the legend source of the scale read (or being read)
        this._reading = null;
        this._lut = null; // the scale's lookup, once made (for its scale)
        this._lutFor = null;
        this._making = null; // its making, for the scale _makingFor
        this._makingFor = null;
        this._written = null; // the slot and lookup the shared texture holds for it
        this._slot = -1;
        this._mode = AS_DRAWN;
        this._rampBytes = null; // its ramp on the CPU (a stack of pictures)
        this._disposed = false;
        this.settings = { normMin: 0, normMax: 100, unit: '%', decimals: 0, title: dataset.name };
        // A ramp other than Server Bitmap saved with the project: recoloured once its scale is read
        if (this._recoloured()) this.read().then(() => this._apply());
    }

    /** Whether the editor picked a ramp other than Server Bitmap for it, its stops kept */
    _recoloured() {
        const ramp = this.dataset.colorRamp;
        return !!ramp?.name && ramp.name !== SERVER_BITMAP && !!ramp.stops?.length;
    }

    /** Server Bitmap's stops: its legend's colours (as few as draw its bar), else by brightness black to white */
    get serverStops() {
        return copy(this.scale?.stops ?? BRIGHTNESS_STOPS);
    }

    /** The stops the editor shows: its server's, or the ramp picked (its stops kept) */
    get gradientStops() {
        return this._recoloured() ? copy(this.dataset.colorRamp.stops) : this.serverStops;
    }

    /**
     * The editor's stops (a pick, an edit): under Server Bitmap the server's colours, drawn as they are; else the
     * pixels recoloured on them (kept with the choice, saved)
     * @param {{position: number, color: string}[]} stops
     */
    setGradientStops(stops) {
        const ramp = this.dataset.colorRamp;
        if (!ramp) return;
        if (ramp.name === SERVER_BITMAP || !stops?.length) delete ramp.stops;
        else ramp.stops = copy(stops);
        this._apply();
    }

    /** Its choice restored onto the dataset after its layer was made (a project's recipe replayed): drawn so */
    restored() {
        if (this._recoloured()) this.read().then(() => this._apply());
        else if (this._mode !== AS_DRAWN) this._apply();
    }

    /**
     * Its scale read (once a legend: again when its style's legend is another), the editor's Server Bitmap stops
     * with it
     * @returns {Promise<Object>} The scale
     */
    read() {
        const source = legendSource(this.dataset.wmsMetadata, this._host.style());
        if (this._reading && this._source?.key === source.key) return this._reading;
        this._source = source;
        const reading = (this._reading = this._readScale(source).then((scale) => {
            if (this._reading !== reading || this._disposed) return this.scale;
            const before = this.scale;
            this.scale = scale;
            this.settings.title = scale.kind === 'brightness' ? `${this.dataset.name} (brightness)` : this.dataset.name;
            if (before !== scale) this._host.changed('stops');
            return scale;
        }));
        return reading;
    }

    async _readScale(source) {
        if (source.declared) {
            const bar = declaredBar(source.declared);
            if (bar) return { kind: 'declared', bar, stops: barStops(bar) };
        } else if (source.url) {
            try {
                const { rgba, width, height } = await readLegendImage(source.url);
                const bar = legendBar(rgba, width, height);
                if (bar) return { kind: 'legend', bar, stops: barStops(bar) };
                log.info(`${this.dataset.name}: no colour bar in its legend, by brightness`);
            } catch (err) {
                log.info(`${this.dataset.name}: legend not read (${err.message}), by brightness`);
            }
        }
        return { kind: 'brightness', bar: null, stops: copy(BRIGHTNESS_STOPS) };
    }

    /** The style drawn changed: its legend read again, if read before (recoloured on it; the editor's stops) */
    styleChanged() {
        if (!this._source || legendSource(this.dataset.wmsMetadata, this._host.style()).key === this._source.key)
            return;
        this.read().then(() => this._apply());
    }

    /**
     * How the shaders draw it: [its scale (AS_DRAWN, BY_LEGEND, BY_BRIGHTNESS), its slot]
     * @returns {number[]}
     */
    recolour() {
        return [this._mode, Math.max(0, this._slot)];
    }

    /**
     * Recoloured in a stack of pictures (pictureRecolourer.js): its scale, its lookup (null by brightness) and its
     * ramp's texels; null when drawn as it is
     */
    get stacked() {
        if (this._mode === AS_DRAWN || !this._rampBytes) return null;
        return { mode: this._mode, lut: this._mode === BY_LEGEND ? this._lut : null, ramp: this._rampBytes };
    }

    /** Recoloured as the editor chose: on its scale (read, its lookup made) at a slot, else as drawn */
    async _apply() {
        if (this._disposed) return;
        if (!this._recoloured()) {
            this._setMode(AS_DRAWN);
            return;
        }
        const scale = await this.read();
        if (this._disposed || !this._recoloured()) return;
        const slot = acquireScaleSlot(this);
        if (slot < 0) {
            log.warn(`${this.dataset.name}: not recoloured, ${SCALE_SLOTS} pictures already are`);
            this._setMode(AS_DRAWN);
            return;
        }
        this._slot = slot;
        if (scale.kind !== 'brightness') {
            // Its lookup made once a scale (a few hundred ms, in slices), written in its slot once
            if (this._lutFor !== scale) {
                if (this._makingFor !== scale) {
                    this._makingFor = scale;
                    this._making = scaleLut(scale.bar).then((lut) => {
                        if (this._makingFor !== scale) return;
                        this._lut = lut;
                        this._lutFor = scale;
                    });
                }
                await this._making;
                const stale = this.scale !== scale || this._lutFor !== scale || this._slot !== slot;
                if (this._disposed || !this._recoloured() || stale) return;
            }
            if (this._written?.slot !== slot || this._written.lut !== this._lut) {
                writeScaleLut(slot, this._lut);
                this._written = { slot, lut: this._lut };
            }
        }
        // The stops as they are now (an edit while its lookup was made)
        const stops = this.dataset.colorRamp.stops;
        writeScaleRamp(slot, stops);
        this._rampBytes = rampBytes(stops);
        const mode = scale.kind === 'brightness' ? BY_BRIGHTNESS : BY_LEGEND;
        if (mode !== this._mode) this._setMode(mode);
        else this._host.changed('ramp');
    }

    _setMode(mode) {
        if (mode === AS_DRAWN) {
            releaseScaleSlot(this);
            this._slot = -1;
            this._written = null;
            this._rampBytes = null;
        }
        if (mode === this._mode) return;
        this._mode = mode;
        this._host.changed('mode');
    }

    dispose() {
        this._disposed = true;
        releaseScaleSlot(this);
        this._slot = -1;
        this._written = null;
    }
}
