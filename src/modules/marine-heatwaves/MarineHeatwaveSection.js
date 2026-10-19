/**
 * MarineHeatwaveSection.js - The Data Analysis panel's Marine Heat Waves
 * section: a marine temperature source's series over time (one depth or all
 * depths averaged) with its periods' gaps, a playhead coupled to the
 * timeline, and the source's readiness. Detection (Hobday et al. 2016) is
 * NOT_ESTABLISHED: the readout says PENDING with the source's reason.
 */
import { DataSpec } from '../../project/Dataset.js';
import { projectManager } from '../../project/ProjectManager.js';

/** A station's layer (its file `meta` and loaded `periods`), else null. */
function stationEntry(app, datasetId) {
    const layer = datasetId ? app.layers?.get(datasetId) : null;
    return layer?.periods?.length ? layer : null;
}

/**
 * Resolve MHW eligibility for the currently selected dataset (or group).
 * Checks source-specific marineHeatwave metadata (variable, units, source
 * provenance) rather than generic DataSpec type.
 *
 * Three states: not-applicable, eligible-but-missing-required-inputs, ready.
 * In this slice NO source has validated ready inputs.
 *
 * @param {Object} app - Its layers hold the stations' data
 * @returns {{applicable:boolean, eligible:boolean, ready:boolean, reason:string,
 *            datasetId:string|null, stationEntry:object|null,
 *            variable:string, units:string, source:string}}
 */
export function mhwEligibility(app) {
    const pm = projectManager;
    if (!pm) return { applicable: false, reason: 'No project manager' };

    // Group mode: inspect children for marine-temperature presence
    if (pm.activeGroupId && Array.isArray(pm.activeGroupChildren) && pm.activeGroupChildren.length > 1) {
        let hasMarineTemp = false;
        for (const childId of pm.activeGroupChildren) {
            const cds = pm.getDataset(childId);
            if (!cds) continue;
            const mhw = cds.dataMetadata?.marineHeatwave;
            if (mhw?.applicable && (mhw.variable === 'temperature' || mhw.variable === 'thetao')) {
                hasMarineTemp = true;
                break;
            }
        }
        if (!hasMarineTemp) {
            return { applicable: false, reason: 'No marine temperature child in group' };
        }
        return {
            applicable: true,
            eligible: false,
            ready: false,
            reason: 'Select a single marine temperature layer. Group pools different stations, losing local ownership.',
            datasetId: null,
            stationEntry: null,
        };
    }

    // Resolve the selected dataset ID at every call — never cache
    const dsId = pm.activeDatasetId || (pm.activeGroupChildren?.length === 1 ? pm.activeGroupChildren[0] : null);
    if (!dsId) return { applicable: false, reason: 'No dataset selected' };

    const ds = pm.getDataset(dsId);
    if (!ds) return { applicable: false, reason: 'Dataset not found' };

    const mhwMeta = ds.dataMetadata?.marineHeatwave;

    // Legacy TS_WATER_COLUMN without marineHeatwave metadata
    if (!mhwMeta) {
        if (ds.dataSpec === DataSpec.TS_WATER_COLUMN) {
            const st = stationEntry(app, dsId);
            return {
                applicable: true,
                eligible: true,
                ready: false,
                reason: 'No marine heatwave readiness metadata on legacy TS source. Computation BLOCKED.',
                datasetId: dsId,
                stationEntry: st,
            };
        }
        return { applicable: false, reason: 'Not a marine temperature source' };
    }

    if (!mhwMeta.applicable) {
        return { applicable: false, reason: mhwMeta.reason || 'Not applicable' };
    }

    // TS station: require ts-station adapter + temperature variable
    if (ds.dataSource?.type === 'ts-station') {
        const st = stationEntry(app, dsId);
        return {
            applicable: true,
            eligible: true,
            ready: false, // Always false -- no validated baseline/observation path
            reason: mhwMeta.reason || 'No documented daily preparation and aligned seasonal baseline.',
            datasetId: dsId,
            stationEntry: st,
            variable: mhwMeta.variable || 'temperature',
            units: mhwMeta.units,
            source: mhwMeta.source,
        };
    }

    // MEDSEA: require medsea-converted adapter + thetao + degC
    if (ds.dataSource?.type === 'tiled-binary' && ds.dataSource?.format === 'medsea-converted') {
        if (mhwMeta.variable !== 'thetao' || mhwMeta.units !== 'degC') {
            return {
                applicable: false,
                reason: 'Variable ' + mhwMeta.variable + '/' + mhwMeta.units + ' is not marine temperature',
            };
        }
        const temporal = mhwMeta.temporalResolution || 'unknown';
        const reason =
            temporal === 'P1M-m'
                ? 'Monthly: daily persistence cannot be inferred. Seasonal baseline absent.'
                : 'Absent local spatial/depth physical series and aligned seasonal mean/P90. Provenance inconsistency.';
        return {
            applicable: true,
            eligible: true,
            ready: false, // Always false -- no validated inputs
            reason,
            datasetId: dsId,
            stationEntry: null,
            variable: mhwMeta.variable,
            units: mhwMeta.units,
            source: mhwMeta.source,
        };
    }

    // All other source types: not applicable
    return { applicable: false, reason: 'Source type not recognized as marine temperature' };
}

export class MarineHeatwaveSection {
    /**
     * @param {Object} panel - The Data Analysis panel (APP, element, createFolder, wrapWithResizeHandles)
     * @param {HTMLElement} body - Where the section goes
     */
    constructor(panel, body) {
        this.panel = panel;
        this.app = panel.APP;
        const mhwFolder = panel.createFolder('Marine Heat Waves', body, true);
        this.folder = mhwFolder.folder; // shown while the selection is a marine temperature source
        const mc = mhwFolder.content;

        // Depth selector row
        const depthBar = document.createElement('div');
        depthBar.style.cssText = `
            display:flex; align-items:center; gap:6px;
            padding:5px 10px;
            background:rgba(20,20,35,0.5);
            border-bottom:1px solid #333355;
        `;
        const depthLabel = document.createElement('span');
        depthLabel.style.cssText = 'color:#888; font-size:10px;';
        depthLabel.textContent = 'Depth:';
        depthBar.appendChild(depthLabel);

        const depthSelect = document.createElement('select');
        depthSelect.style.cssText = `
            background:rgba(15,15,25,0.9); border:1px solid #4fc3f7;
            color:#ccc; border-radius:3px; padding:2px 6px;
            font-family:inherit; font-size:10px;
            cursor:pointer; flex:1;
        `;
        depthSelect.innerHTML = `
            <option value="avg">All Depths (Average)</option>
            <option value="0">\u22125 m</option>
            <option value="1">\u221210 m</option>
            <option value="2">\u221215 m</option>
            <option value="3">\u221220 m</option>
        `;
        depthBar.appendChild(depthSelect);
        mc.appendChild(depthBar);
        this._depthSelect = depthSelect;
        depthSelect.addEventListener('change', () => this.draw());

        // MHW Canvas
        const mhwCanvas = document.createElement('canvas');
        mhwCanvas.style.cssText = 'display:block; width:100%; height:200px;';
        mc.appendChild(this.panel.wrapWithResizeHandles(mhwCanvas, 80, 500));
        this._canvas = mhwCanvas;
        this._ctx = mhwCanvas.getContext('2d');

        // Playhead bar (white semi-transparent, draggable, coupled to Timeline)
        const playhead = document.createElement('div');
        playhead.style.cssText = `
            position:absolute; top:5px; bottom:5px; width:1px;
            background:rgba(255,255,255,0.55); pointer-events:none;
            display:none; z-index:2;
        `;
        // Wider invisible hit area for dragging
        const playheadHit = document.createElement('div');
        playheadHit.style.cssText = `
            position:absolute; top:5px; bottom:5px; width:11px;
            cursor:ew-resize; pointer-events:auto; display:none; z-index:3;
            transform:translateX(-5px);
        `;
        // The wrapper from wrapWithResizeHandles has position:relative
        const canvasWrapper = mhwCanvas.parentElement;
        canvasWrapper.appendChild(playhead);
        canvasWrapper.appendChild(playheadHit);
        this._playhead = playhead;
        this._playheadHit = playheadHit;
        this._epochMin = 0;
        this._epochMax = 0;
        this._pad = { left: 42, right: 8 };

        this._bindPlayheadDrag(mhwCanvas, playheadHit);

        this._resizeObserver = new ResizeObserver(() => this.resize());
        this._resizeObserver.observe(mhwCanvas);

        // Stats readout
        const stats = document.createElement('div');
        stats.style.cssText = `
            padding:4px 10px;
            border-top:1px solid #333355;
            background:rgba(20,20,35,0.5);
            font-size:10px; color:#888;
            flex-shrink:0;
        `;
        stats.textContent = 'No data loaded';
        mc.appendChild(stats);
        this._stats = stats;
    }

    resize() {
        if (!this._canvas || this.panel.element?.style.display === 'none') return;
        const rect = this._canvas.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0) return;
        const dpr = window.devicePixelRatio || 1;
        this._canvas.width = rect.width * dpr;
        this._canvas.height = rect.height * dpr;
        this._ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        this.draw();
    }

    /**
     * Extract temperature time series for a given depth (or averaged) across all TS periods.
     * Epoch values are in SECONDS (sourced from TS JSON metadata, not converted).
     * @param {number|string} depthIdx - Depth index (0-3) or 'avg' for all-depth average
     * @returns {Array<{epoch:number, temp:number, periodIdx:number}>} epoch in seconds
     */
    _extractTimeSeries(depthIdx) {
        // Resolve owner at call time -- no APP global aliases, no cached group pooling
        const eligibility = mhwEligibility(this.app);
        if (!eligibility.applicable || !eligibility.datasetId) return [];

        const dsId = eligibility.datasetId;
        const ds = projectManager.getDataset(dsId);
        if (!ds) return [];

        // TS station: get meta/periods from registry at call time
        if (ds.dataSource?.type === 'ts-station') {
            const st = stationEntry(this.app, dsId);
            if (!st) return [];
            return this._extractStationSeries(st.meta, st.periods, depthIdx);
        }

        // MEDSEA and other sources: no TS series extraction
        return [];
    }

    /** Shared helper — extract time series from one station's meta+periods */
    _extractStationSeries(meta, periods, depthIdx) {
        if (!periods?.length || !meta) return [];

        const nD = meta.numDepths;
        const normMin = meta.temperature?.normMin ?? 0;
        const normMax = meta.temperature?.normMax ?? 1;
        const series = [];

        for (let p = 0; p < periods.length; p++) {
            const period = periods[p];
            const pm = period.meta;
            const data = period.data;
            if (!data) continue;

            const fc = pm.frameCount;
            const epochStep = fc > 1 ? (pm.lastEpoch - pm.firstEpoch) / (fc - 1) : 0;

            for (let f = 0; f < fc; f++) {
                let norm;
                if (depthIdx === 'avg') {
                    let sum = 0,
                        count = 0;
                    for (let d = 0; d < nD; d++) {
                        const v = data[f * nD + d];
                        if (isFinite(v)) {
                            sum += v;
                            count++;
                        }
                    }
                    norm = count > 0 ? sum / count : NaN;
                } else {
                    norm = data[f * nD + depthIdx];
                }
                if (!isFinite(norm)) continue;

                const temp = normMin + norm * (normMax - normMin);
                const epoch = pm.firstEpoch + f * epochStep;
                series.push({ epoch, temp, periodIdx: p });
            }
        }
        return series;
    }

    /**
     * Detect Marine Heat Wave events from a temperature time series.
     * MHW = temperature ≥ 90th percentile for ≥5 consecutive days (Hobday et al. 2016).
     *
     * NOTE on epoch units: TS JSON metadata stores epochs in SECONDS (Unix time).
     * _extractTimeSeries() passes them through unchanged, so all arithmetic here
     * is in seconds. The UI layer (ControlFactory dateRange slider) uses milliseconds
     * via a ×1000 conversion in prism-app.html — that is a separate code path.
     *
     * @param {Array} series - Output from _extractTimeSeries; epoch values in SECONDS
     * @returns {{threshold:number, mean:number, events:Array}}
     */
    _detectMHW(/* series - unused: detection NOT_ESTABLISHED */) {
        // MHW detection NOT_ESTABLISHED. No validated seasonal climatological
        // baseline, aligned P90, or daily persistence algorithm available.
        // Reference fixture calculation remains NOT_ESTABLISHED.
        // Do not add unvalidated replacement algorithm.
        return {
            threshold: NaN,
            mean: NaN,
            events: null,
            ready: false,
            resolution: '',
            reason: 'MHW detection NOT_ESTABLISHED. No validated seasonal climatological baseline or daily persistence algorithm. R4 NOT ACCEPTED, science NOT ESTABLISHED.',
        };
    }

    /**
     * Draw the MHW time-series graph: temperature vs time with MHW events highlighted.
     */
    draw() {
        const ctx = this._ctx;
        const canvas = this._canvas;
        if (!ctx || !canvas) return;

        const dpr = window.devicePixelRatio || 1;
        const w = canvas.width / dpr;
        const h = canvas.height / dpr;
        if (w <= 0 || h <= 0) return;

        ctx.clearRect(0, 0, w, h);

        // Extract time series
        const depthVal = this._depthSelect?.value || 'avg';
        const depthIdx = depthVal === 'avg' ? 'avg' : parseInt(depthVal);
        const series = this._extractTimeSeries(depthIdx);

        if (series.length === 0) {
            const eligibility = mhwEligibility(this.app);
            const msg = eligibility.reason || 'No temperature data available';
            ctx.fillStyle = '#555';
            ctx.font = '11px Play, monospace';
            ctx.textAlign = 'center';
            const words = msg.split(' ');
            let line = '',
                lineY = h / 2 - 10;
            for (const word of words) {
                const test = line ? line + ' ' + word : word;
                if (ctx.measureText(test).width > w - 20 && line) {
                    ctx.fillText(line, w / 2, lineY);
                    line = word;
                    lineY += 14;
                } else {
                    line = test;
                }
            }
            if (line) ctx.fillText(line, w / 2, lineY);
            if (this._stats) this._stats.textContent = msg;
            this._epochMin = 0;
            this._epochMax = 0;
            this._updatePlayheadPos();
            return;
        }

        // Graph layout
        const pad = { left: 42, right: 8, top: 14, bottom: 30 };
        const gw = w - pad.left - pad.right;
        const gh = h - pad.top - pad.bottom;

        const epochMin = series[0].epoch;
        const epochMax = series[series.length - 1].epoch;
        const epochRange = epochMax - epochMin || 1;

        let tempMin = Infinity,
            tempMax = -Infinity;
        for (const s of series) {
            tempMin = Math.min(tempMin, s.temp);
            tempMax = Math.max(tempMax, s.temp);
        }
        const tempPad = (tempMax - tempMin) * 0.08 || 1;
        tempMin -= tempPad;
        tempMax += tempPad;
        const tempRange = tempMax - tempMin;

        const toX = (epoch) => pad.left + ((epoch - epochMin) / epochRange) * gw;
        const toY = (temp) => pad.top + gh - ((temp - tempMin) / tempRange) * gh;

        // Store for playhead positioning
        this._epochMin = epochMin;
        this._epochMax = epochMax;

        // ── Grid ──
        ctx.strokeStyle = 'rgba(79,195,247,0.08)';
        ctx.setLineDash([2, 3]);
        ctx.lineWidth = 0.5;
        for (let i = 0; i <= 4; i++) {
            const y = pad.top + (gh * i) / 4;
            ctx.beginPath();
            ctx.moveTo(pad.left, y);
            ctx.lineTo(pad.left + gw, y);
            ctx.stroke();
        }
        ctx.setLineDash([]);

        // ── Temperature curve (binned for performance) ──
        const numBins = Math.max(1, Math.ceil(gw));
        const bins = [];
        for (let i = 0; i < numBins; i++) bins.push({ sum: 0, count: 0, min: Infinity, max: -Infinity });

        for (const s of series) {
            const px = Math.min(
                numBins - 1,
                Math.max(0, Math.floor(((s.epoch - epochMin) / epochRange) * (numBins - 1)))
            );
            bins[px].sum += s.temp;
            bins[px].count++;
            bins[px].min = Math.min(bins[px].min, s.temp);
            bins[px].max = Math.max(bins[px].max, s.temp);
        }

        // Min/max range fill
        ctx.beginPath();
        let started = false;
        for (let i = 0; i < numBins; i++) {
            if (bins[i].count === 0) {
                started = false;
                continue;
            }
            const x = pad.left + i;
            if (!started) {
                ctx.moveTo(x, toY(bins[i].max));
                started = true;
            } else ctx.lineTo(x, toY(bins[i].max));
        }
        for (let i = numBins - 1; i >= 0; i--) {
            if (bins[i].count === 0) continue;
            ctx.lineTo(pad.left + i, toY(bins[i].min));
        }
        ctx.closePath();
        ctx.fillStyle = 'rgba(79,195,247,0.08)';
        ctx.fill();

        // Average curve
        ctx.beginPath();
        started = false;
        for (let i = 0; i < numBins; i++) {
            if (bins[i].count === 0) {
                started = false;
                continue;
            }
            const x = pad.left + i;
            const y = toY(bins[i].sum / bins[i].count);
            if (!started) {
                ctx.moveTo(x, y);
                started = true;
            } else ctx.lineTo(x, y);
        }
        ctx.strokeStyle = '#4fc3f7';
        ctx.lineWidth = 1.2;
        ctx.stroke();

        // ── Y-axis labels ──
        ctx.fillStyle = '#666';
        ctx.font = '9px Play, monospace';
        ctx.textAlign = 'right';
        ctx.fillText(`${tempMax.toFixed(1)}\u00b0`, pad.left - 4, pad.top + 8);
        ctx.fillText(`${tempMin.toFixed(1)}\u00b0`, pad.left - 4, pad.top + gh);
        ctx.fillText(`${((tempMax + tempMin) / 2).toFixed(1)}\u00b0`, pad.left - 4, pad.top + gh / 2 + 3);

        // ── X-axis labels (years) ──
        ctx.fillStyle = '#666';
        ctx.font = '9px Play, monospace';
        ctx.textAlign = 'center';
        const startYear = new Date(epochMin * 1000).getFullYear();
        const endYear = new Date(epochMax * 1000).getFullYear();
        for (let yr = startYear; yr <= endYear + 1; yr++) {
            const yrEpoch = new Date(yr, 0, 1).getTime() / 1000;
            if (yrEpoch < epochMin || yrEpoch > epochMax) continue;
            const x = toX(yrEpoch);
            ctx.fillText(String(yr), x, h - pad.bottom / 2 + 6);
            ctx.strokeStyle = 'rgba(79,195,247,0.15)';
            ctx.lineWidth = 0.5;
            ctx.beginPath();
            ctx.moveTo(x, pad.top);
            ctx.lineTo(x, pad.top + gh);
            ctx.stroke();
        }

        // ── Period gap markers (resolved owner, not APP globals) ──
        const eligibility = mhwEligibility(this.app);
        if (eligibility.datasetId) {
            const ownerSt = stationEntry(this.app, eligibility.datasetId);
            const periods = ownerSt?.periods;
            if (periods) {
                ctx.strokeStyle = 'rgba(255,255,255,0.1)';
                ctx.setLineDash([2, 4]);
                ctx.lineWidth = 0.5;
                for (let p = 1; p < periods.length; p++) {
                    const gap = periods[p].meta.firstEpoch - periods[p - 1].meta.lastEpoch;
                    if (gap > 3600) {
                        const mid = (periods[p - 1].meta.lastEpoch + periods[p].meta.firstEpoch) / 2;
                        const x = toX(mid);
                        ctx.beginPath();
                        ctx.moveTo(x, pad.top);
                        ctx.lineTo(x, pad.top + gh);
                        ctx.stroke();
                    }
                }
                ctx.setLineDash([]);
            }
        }

        // ── Stats readout: MHW PENDING status ──
        if (this._stats) {
            const ownerSt = stationEntry(this.app, eligibility.datasetId);
            const depths = ownerSt?.meta?.depths;
            const depthStr =
                depthVal === 'avg' ? 'all depths' : depths?.[depthIdx] != null ? depths[depthIdx] + ' m' : '?';
            const reason = eligibility.reason || 'MHW detection NOT_ESTABLISHED';
            this._stats.textContent = depthStr + ' | MHW PENDING: ' + reason;
        }

        // Reposition playhead if active
        this._updatePlayheadPos();
    }

    /**
     * Set MHW playhead position from timeline progress (0-1).
     * Called by TimelineAnimator via registered adapter.
     */
    setPlayhead(progress) {
        this._playheadProgress = progress;
        this._updatePlayheadPos();
    }

    /** Reposition the MHW playhead div based on stored progress and epoch range */
    _updatePlayheadPos() {
        if (!this._playhead || !this._canvas) return;
        const progress = this._playheadProgress;
        if (progress == null || this._epochMax <= this._epochMin) {
            this._playhead.style.display = 'none';
            this._playheadHit.style.display = 'none';
            return;
        }

        // Map timeline progress → epoch via timeline's time range
        const tr = this.app.timelinePanel?.timeRange;
        if (!tr || tr.max <= tr.min) {
            this._playhead.style.display = 'none';
            this._playheadHit.style.display = 'none';
            return;
        }

        const epochSec = (tr.min + progress * (tr.max - tr.min)) / 1000;
        const canvasRect = this._canvas.getBoundingClientRect();
        const cssW = canvasRect.width;
        if (cssW <= 0) return;

        const pad = this._pad;
        const gw = cssW - pad.left - pad.right;
        const epochRange = this._epochMax - this._epochMin || 1;
        const x = pad.left + ((epochSec - this._epochMin) / epochRange) * gw;

        // Only show when playhead is within the graph area
        if (x < pad.left || x > pad.left + gw) {
            this._playhead.style.display = 'none';
            this._playheadHit.style.display = 'none';
            return;
        }

        this._playhead.style.display = 'block';
        this._playhead.style.left = x + 'px';
        this._playheadHit.style.display = 'block';
        this._playheadHit.style.left = x + 'px';
    }

    /** Bind drag events for the MHW playhead hit area */
    _bindPlayheadDrag(canvas, hitArea) {
        let dragging = false;

        const seek = (clientX) => {
            const canvasRect = canvas.getBoundingClientRect();
            const cssW = canvasRect.width;
            const pad = this._pad;
            const gw = cssW - pad.left - pad.right;
            if (gw <= 0) return;

            const localX = clientX - canvasRect.left;
            const frac = Math.max(0, Math.min(1, (localX - pad.left) / gw));
            const epochRange = this._epochMax - this._epochMin || 1;
            const epochSec = this._epochMin + frac * epochRange;

            // Convert epoch to timeline progress
            const tr = this.app.timelinePanel?.timeRange;
            if (!tr || tr.max <= tr.min) return;
            const progress = Math.max(0, Math.min(1, (epochSec * 1000 - tr.min) / (tr.max - tr.min)));

            if (this.app.timelineAnimator) this.app.timelineAnimator.setProgress(progress);
            if (this.app.timelinePanel) this.app.timelinePanel.setProgress(progress);
        };

        hitArea.addEventListener('mousedown', (e) => {
            e.preventDefault();
            e.stopPropagation();
            dragging = true;
            seek(e.clientX);
        });

        // Also allow clicking directly on the canvas to jump
        canvas.addEventListener('mousedown', (e) => {
            if (this._playheadProgress == null) return;
            if (this._epochMax <= this._epochMin) return;
            dragging = true;
            seek(e.clientX);
        });

        document.addEventListener('mousemove', (e) => {
            if (!dragging) return;
            seek(e.clientX);
        });

        document.addEventListener('mouseup', () => {
            dragging = false;
        });
    }

    /** Stop watching the canvas size */
    dispose() {
        this._resizeObserver?.disconnect();
    }
}
