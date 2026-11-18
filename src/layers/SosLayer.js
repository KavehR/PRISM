/**
 * SosLayer.js - Layer of an OGC SOS stations dataset. At creation it fetches
 * one GetObservation per station (3 at a time), writes the series and the
 * time / value ranges back to the dataset, and joins the timeline, which
 * recolours stations by their value at the scrubbed time. Stations stand
 * where the dataset's Placement says (default: the surface), on the
 * reference terrain (host.terrain).
 */
import { SOSStationRenderer } from '../rendering/renderers/SOSStationRenderer.js';
import { createSOSTooltipProvider } from '../ui/providers/SOSTooltipProvider.js';
import { parseObservations } from '../data/parsers/sos/OmObservationParser.js';
import { createLogger } from '../utils/Logger.js';
import { FinestGround, placementMetres } from '../utils/placement.js';
import { datasetBBox, datasetOpacity, followTerrain, progressIn, shownDate } from './common.js';
import { GlobeBoxClip, throttled } from './grownGlobe.js';

const log = createLogger('SosLayer');

const MAX_CONCURRENCY = 3; // same cap as the stream loaders

/**
 * @param {Object} dataset
 * @param {Object} host - LayerList host; `timeline` {register, unregister,
 *   setTimeRange}, `status(text, level)` and `terrain` the stations stand on
 */
export function createSosLayer(dataset, host) {
    return new SosLayer(dataset, host);
}

/** @returns {string} Where a dataset's stations stand (Placement control; placement.js) */
export function stationsPlacement(dataset) {
    return dataset.visualization?.placement ?? 'surface';
}

function getObservationUrl(sm, stationId) {
    const u = new URL(sm.serverUrl);
    u.searchParams.set('SERVICE', 'SOS');
    u.searchParams.set('VERSION', sm.version || '2.0.0');
    u.searchParams.set('REQUEST', 'GetObservation');
    u.searchParams.set('offering', sm.offeringId);
    u.searchParams.set('observedProperty', sm.observedProperty);
    if (stationId) u.searchParams.set('featureOfInterest', stationId);
    // WaterML 2.0 when advertised, else the server's default. No
    // temporalFilter: servers return the offering's phenomenonTime window.
    const wml = (sm.responseFormats || []).find((f) => /waterml\/2\.0/i.test(f));
    if (wml) u.searchParams.set('responseFormat', wml);
    return u.toString();
}

class SosLayer {
    constructor(dataset, host) {
        this.dataset = dataset;
        this.host = host;
        this.bbox = datasetBBox(dataset);
        this._visible = true;
        this._exag = { surface: 1, depth: 1 };
        this._placement = stationsPlacement(dataset);
        this._mode = host.projection();
        this._clip = new GlobeBoxClip(); // on the globe, only inside its data viewport box
        this._growth = 1;
        // Placed again on the globe when held keys grow it: at most every 100 ms
        this._regrow = throttled(() => this.renderer.setGrowth(this._growth));
        this.renderer = new SOSStationRenderer(host.scene, {
            datasetId: dataset.id,
            opacity: datasetOpacity(dataset, 0.92),
            projection: host.projection(),
            globeClip: this._clip,
        });
        this._hover = createSOSTooltipProvider(null, () => [{ dataset, renderer: this.renderer }]);
        this._follow = followTerrain(
            host.terrain,
            () => {
                this._place();
                host.requestRender?.(2);
            },
            () => this._visible
        );
        this._place();
        const stations = Array.isArray(dataset.sosMetadata?.stations) ? dataset.sosMetadata.stations : [];
        this.renderer.setStations(stations);
        this._abort = new AbortController();
        this._load(dataset, stations).catch((err) => {
            if (!this._disposed) log.warn(`SOS load failed for ${dataset.name}: ${err?.message || err}`);
        });
    }

    _status(text, level) {
        if (!this._disposed) this.host.status?.(text, level);
    }

    async _load(dataset, stations) {
        const sm = dataset.sosMetadata;
        if (stations.length === 0) {
            this._status('SOS: no stations found for offering', 'warn');
            return;
        }
        this._status(`SOS: fetching ${stations.length} stations...`, 'info');
        let observed = 0;
        let minT = Infinity;
        let maxT = -Infinity;
        let minV = Infinity;
        let maxV = -Infinity;
        let uom = '';

        const fetchOne = async (station) => {
            try {
                const res = await fetch(getObservationUrl(sm, station.id), {
                    headers: { Accept: 'application/xml, text/xml, */*' },
                    signal: this._abort.signal,
                });
                if (!res.ok) throw new Error(`GetObservation HTTP ${res.status}`);
                const series = [];
                for (const obs of parseObservations(await res.text()).observations) {
                    if (obs.uom && !uom) uom = obs.uom;
                    for (const tv of obs.timeseries) series.push(tv);
                }
                series.sort((a, b) => a.time - b.time);
                station.timeseries = series;
                station.uom = uom;
                for (const tv of series) {
                    if (tv.time < minT) minT = tv.time;
                    if (tv.time > maxT) maxT = tv.time;
                    if (Number.isFinite(tv.value)) {
                        if (tv.value < minV) minV = tv.value;
                        if (tv.value > maxV) maxV = tv.value;
                    }
                }
                observed++;
            } catch (err) {
                if (!this._disposed) log.warn(`SOS GetObservation failed for ${station.id}: ${err?.message || err}`);
            }
        };
        const queue = stations.slice();
        const workers = [];
        for (let i = 0; i < MAX_CONCURRENCY; i++) {
            workers.push(
                (async () => {
                    while (queue.length > 0 && !this._disposed) await fetchOne(queue.shift());
                })()
            );
        }
        await Promise.all(workers);
        if (this._disposed) return;

        if (!Number.isFinite(minT) || !Number.isFinite(maxT)) {
            this._status(`SOS: parsed ${observed}/${stations.length} responses, no observations in window`, 'warn');
            return;
        }
        if (!Number.isFinite(minV) || !Number.isFinite(maxV) || minV === maxV) {
            // Degenerate value span: widen so the colormap has a range.
            minV = 0;
            maxV = 1;
        }
        sm.timeRange = { min: minT, max: maxT };
        sm.valueRange = { min: minV, max: maxV };
        sm.decodedAt = Date.now();
        sm.stations = stations;
        const r = this.renderer;
        r.setStations(stations);
        r.setTimeRange(minT, maxT);
        r.setValueRange(minV, maxV);
        r.setProgress(0);

        this.host.timeline?.register(this);
        if (maxT > 0) this.host.timeline?.setTimeRange({ min: minT, max: maxT });
        this._status(`SOS ready: ${observed}/${stations.length} stations${uom ? ', unit=' + uom : ''}`, 'success');
        log.info(
            `SOS stations ready: ${dataset.name} (${observed}/${stations.length} observed, value=[${minV.toFixed(3)}, ${maxV.toFixed(3)}])`
        );
    }

    /** Timeline: recolour stations by their value at the shown date. */
    setProgress(progress) {
        const tr = this.dataset.sosMetadata?.timeRange;
        const shown = this.host.timeline?.range?.();
        this.renderer.setProgress(tr?.max > tr?.min ? progressIn(tr, shownDate(shown, progress, tr)) : progress);
    }

    setVisible(visible) {
        this._visible = !!visible;
        this.renderer.setVisible(visible);
        if (this._visible) this._follow.show();
    }

    // Hover (K09): the station under the pointer, with its value at the shown date
    hoverTargets(raycaster, camDist) {
        return this._hover.isActive() ? this._hover.getTargets(raycaster, camDist) : [];
    }

    hoverInfo(hit, event) {
        // On the globe only inside its data viewport box
        if (hit?.point && !this._clip.hasAt(hit.point.x, hit.point.y, hit.point.z)) return null;
        return this._hover.onHit(hit, event);
    }

    hoverRefresh() {
        return this._hover.onRefresh();
    }

    hoverEnd() {
        this._hover.onMiss();
    }

    /** Stations at their placement over the reference terrain's ground. */
    _place() {
        const terrain = this.host.terrain;
        const placement = this._placement;
        const onGround = placement === 'surface' || placement === 'seabed';
        const ground = (this._ground ??= new FinestGround());
        this.renderer.setPlacement(
            (lon, lat, i) => placementMetres(placement, onGround ? ground.at(terrain, i, lon, lat) : NaN),
            { ...this._exag }
        );
        this._follow?.placed();
    }

    /** Where the stations stand (Placement control): 'sea-level' | 'surface' | 'seabed'. */
    setPlacement(placement) {
        this._placement = placement;
        this._place();
    }

    setProjection(mode) {
        this._mode = mode;
        this._clip.set(this._clip.box, mode === 'spherical');
        this.renderer.setProjection(mode);
    }

    /** The globe grown k times: the stations' lift and height over k. */
    setGrowth(k) {
        this._growth = k;
        this._regrow();
    }

    /** The globe's data viewport box: drawn and hovered only inside it. */
    setGlobeBox(box) {
        this._clip.set(box, this._mode === 'spherical');
    }

    setViewport(view) {
        this.renderer.setViewport(view.scaleX, view.scaleZ, view.lonMin, view.lonMax, view.latMin, view.latMax);
    }

    setExaggeration(surface, depth) {
        this._exag = { surface, depth };
        this._place();
    }

    setOpacity(opacity) {
        this.renderer.setOpacity(opacity);
    }

    setRenderOrder(order) {
        this.renderer._group.renderOrder = order;
    }

    getBounds() {
        return { ...this.bbox };
    }

    dispose() {
        this._disposed = true;
        this._regrow.cancel();
        this._abort.abort();
        this._follow.dispose();
        this.host.timeline?.unregister(this);
        this.renderer.dispose();
    }
}
