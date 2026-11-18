/**
 * NamesLayer.js — A Names dataset's layer: one row of a names file (a kind of
 * place, a family of seafloor features: families.js) on its view's stage
 * (NamesBoard.js). The stage draws the names; the layer says whether its row
 * shows, at what opacity and text size, and answers the tooltip of its names.
 *
 * A places row may name a file of people counted near each place
 * (`dataSource.people`, prism-tsunami-people/v1: World Tsunami Risk's flood
 * zone by depth band); its places' tooltips then add their counts.
 */
import { namesStage } from './NamesBoard.js';
import { rowOf } from './families.js';
import { createLogger } from '../../utils/Logger.js';
import { dataUrl } from '../../utils/appUrls.js';

const log = createLogger('Names');

const PEOPLE_FORMAT = 'prism-tsunami-people/v1';
const peopleFiles = new Map(); // path → Promise of the parsed file (shared by the rows naming it)

/** A people file's counts by place (name, latitude, longitude), or null when it cannot be read. */
function readPeople(path) {
    if (!peopleFiles.has(path)) {
        peopleFiles.set(
            path,
            fetch(dataUrl(path))
                .then((res) => (res.ok ? res.json() : Promise.reject(new Error(`HTTP ${res.status}`))))
                .then((file) => {
                    if (file.format !== PEOPLE_FORMAT) throw new Error(`not a ${PEOPLE_FORMAT} file`);
                    const byPlace = new Map(file.places.map((p) => [`${p.name}|${p.lat}|${p.lon}`, p.people]));
                    return { bands: file.bands, radiusKm: file.radiusKm, byPlace };
                })
                .catch((err) => {
                    log.warn(`${path}: ${err.message}`);
                    return null;
                })
        );
    }
    return peopleFiles.get(path);
}

const WORLD = Object.freeze({ west: -180, east: 180, south: -90, north: 90 });

/** @returns {NamesLayer} */
export function createNamesLayer(dataset, host) {
    return new NamesLayer(dataset, host);
}

class NamesLayer {
    constructor(dataset, host) {
        const row = rowOf(dataset.dataSource);
        if (!row) throw new Error(`Names: no such row ${JSON.stringify(dataset.dataSource)}`);
        this.dataset = dataset;
        this.host = host;
        this._stage = namesStage(host);
        this._stage.attach(this);
        this._board = this._stage.board(row.file);
        this._r = this._board.rowIndex(row.show);
        this._visible = dataset.visualization?.visible !== false;
        this._hover = -1;
        this._disposed = false;
        this._board.setRowAlpha(this._r, dataset.visualization?.opacity ?? 1);
        this._board.setRowScale(this._r, dataset.visualization?.textScale ?? 1);
        this._board.show(this._r, this, this._visible);
        this._people = null;
        if (dataset.dataSource?.people) readPeople(dataset.dataSource.people).then((p) => (this._people = p));
        this.ready = this._board.read().then(
            () => {
                if (this._disposed) return false;
                // Data Info: how many names, and where they come from
                dataset._namesCount = this._board.countOf(this._r);
                (dataset.dataMetadata ??= {}).references = this._board.sourcesOf(this._r);
                this.host.requestRender?.(2);
                return true;
            },
            (err) => {
                log.warn(`${dataset.name}: ${err.message}`);
                return false;
            }
        );
    }

    setVisible(visible) {
        this._visible = !!visible;
        this._board.show(this._r, this, this._visible);
        if (!this._visible) this._unhover();
        this.host.requestRender?.(2);
    }

    // Names are placed every frame from the host's projection, viewport and exaggeration
    setProjection() {
        this.host.requestRender?.(2);
    }

    /** The globe grown k times: the names' heights over k (Kaveh 2026-11-15, "Like the plane"). */
    setGrowth(k) {
        this._stage.growth = k;
        this.host.requestRender?.(2);
    }

    /** The globe's data viewport box: names only inside it (Kaveh 2026-11-16, "Inside the box only"). */
    setGlobeBox(box) {
        this._stage.globeBox = box;
        this.host.requestRender?.(2);
    }

    setViewport() {
        this.host.requestRender?.(2);
    }

    setExaggeration() {
        this.host.requestRender?.(2);
    }

    setOpacity(opacity) {
        this._board.setRowAlpha(this._r, opacity);
        this.host.requestRender?.(2);
    }

    /** Text size, × the names' own. */
    setTextScale(scale) {
        this._board.setRowScale(this._r, scale);
        this.host.requestRender?.(2);
    }

    setRenderOrder() {}

    getBounds() {
        return (this._board.row && this._board.boundsOf(this._r)) || { ...WORLD };
    }

    tick() {
        this._stage.tick(this);
    }

    // Hover: the name under the pointer, found on screen (labels never take the mouse)
    hoverPick(event, camera, rect) {
        if (!this._visible || !this._board.row) return null;
        const i = this._board.pick(event.clientX - rect.left, event.clientY - rect.top, this._r);
        if (i < 0) return null;
        this._hover = i;
        return { html: this._board.tooltip(i, this._peopleLines(i)), distance: 0 };
    }

    /** The people counted near place i, deepest band first (none: no lines). */
    _peopleLines(i) {
        const p = this._people;
        const b = this._board;
        const counts = p?.byPlace.get(`${b.names[i]}|${b.lat[i]}|${b.lon[i]}`);
        if (!counts) return [];
        const lines = [
            [
                `Tsunami flood zone within ${p.radiusKm} km`,
                `${counts.reduce((s, v) => s + v, 0).toLocaleString('en-US')} people`,
            ],
        ];
        for (let k = counts.length - 1; k >= 0; k--) {
            if (counts[k] > 0) lines.push([`Water ${p.bands[k].label}`, counts[k].toLocaleString('en-US')]);
        }
        return lines;
    }

    hoverTargets() {
        return [];
    }

    hoverInfo() {
        return null;
    }

    // Its answer is the one shown: the name is underlined
    hoverShown() {
        this._board.highlight(this._hover);
    }

    hoverEnd() {
        this._unhover();
    }

    _unhover() {
        if (this._hover >= 0 && this._board._selected === this._hover) this._board.highlight(-1);
        this._hover = -1;
    }

    dispose() {
        if (this._disposed) return;
        this._disposed = true;
        this._unhover();
        this._board.show(this._r, this, false);
        this._stage.detach(this);
        this.host.requestRender?.(2);
    }
}
