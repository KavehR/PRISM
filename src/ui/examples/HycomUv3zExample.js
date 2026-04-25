/**
 * HycomUv3zExample.js — Examples menu entry: HYCOM uv3z currents.
 *
 * Boots PRISM into a configured Remote Data Stream cascade pointed at
 * HYCOM `GLBy0.08/expt_93.0/uv3z` through the xampp CORS proxy, with
 * Mediterranean ROI extents and a small recent time window pre-filled.
 * Stops short of clicking *Stream Currents* — user reviews and submits.
 *
 * Lives outside the Examples menu's "All dataset types" — that one
 * hydrates EVERY dataset, this one drives a single-scenario debug repro.
 *
 * Related: this scenario was born from the four-bug OPeNDAP currents
 * import chain (`memory/project_opendap_currents_bugs.md`, fix landed
 * 2026-04-26 in `6b2c1d53d` + `e0633f778`). Keeping it as a permanent
 * Examples entry doubles as a regression repro.
 *
 * @license MIT
 */

import { createLogger } from '../../utils/Logger.js';

const log = createLogger('HycomUv3zExample');

const PROXY_BASE = 'http://localhost/prism/api/cors-proxy.php';
const HYCOM_DATASET_PATH = 'tds.hycom.org/thredds/dodsC/GLBy0.08/expt_93.0/uv3z';
const DATASET_URL = `${PROXY_BASE}/${HYCOM_DATASET_PATH}`;

// Mediterranean basin ROI — fits the dataset's −80→90 lat × 0→359.92 lon
// global grid down to a sensible regional subset.
const MEDITERRANEAN_ROI = {
    lat: { min: 30, max: 46 },
    lon: { min: -6, max: 36 },
};

// Recent 10-day window inside expt_93.0's coverage (Dec 2018 → Sep 2024).
// Chosen near the end so the analysis is current; small enough that a
// first-run streaming click doesn't punish the user with a multi-minute
// frame queue.
const TIME_WINDOW = { start: '2024-08-25', end: '2024-09-04' };

/**
 * Wait until a predicate returns truthy. Polls every 100 ms up to
 * `timeoutMs`. Resolves with the predicate's last truthy value or rejects
 * with a timeout error.
 */
async function waitFor(predicate, timeoutMs, label) {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
        const v = predicate();
        if (v) return v;
        await new Promise((r) => setTimeout(r, 100));
    }
    throw new Error(`Timed out waiting for: ${label || 'condition'} (${timeoutMs}ms)`);
}

/**
 * Drive a `<select>` to a specific value and dispatch the change event
 * the panel listens for. Returns the value actually applied.
 */
function setSelect(select, value) {
    if (!select) throw new Error('setSelect: select element is null');
    select.value = value;
    select.dispatchEvent(new Event('change', { bubbles: true }));
    return select.value;
}

/**
 * Run the example. Returns when the cascade is fully populated and
 * extents/time are pre-filled. Throws if the panel/adapter API isn't
 * what we expect (defensive — better than silently mis-driving the UI).
 *
 * @param {object} APP — global PRISM app object
 */
export async function run(APP) {
    if (!APP) throw new Error('APP global not available');

    const panel = APP.remoteDataPanel;
    if (!panel) throw new Error('Remote Data Stream panel not initialised');

    log.info('Setting up HYCOM uv3z currents scenario...');

    // 1. Surface the panel.
    if (typeof panel.show === 'function') panel.show();
    await new Promise((r) => setTimeout(r, 200));

    // 2. Pick OPeNDAP. The Protocol dropdown is the first <select> child
    //    of the panel container; addressing it by element-position keeps
    //    us off the panel's internal API surface.
    const dom = panel.panel || panel.panelElement || document.getElementById('erddap-connector-panel');
    if (!dom) throw new Error('Panel DOM element not found');
    const protocolSelect = dom.querySelector('select');
    if (!protocolSelect) throw new Error('Protocol dropdown not found');
    setSelect(protocolSelect, 'opendap');
    await waitFor(() => panel._adapter?.name === 'OPeNDAP', 5000, 'OPeNDAP adapter active');

    // 3. Server → Custom URL.
    const serverSelect = panel._serverSection?.select;
    setSelect(serverSelect, '__custom__');
    await waitFor(
        () => panel._customUrlInput && getComputedStyle(panel._customUrlInput).display !== 'none',
        3000,
        'Custom URL input visible'
    );

    // 4. Fill the proxy-prefixed dataset URL and commit via Enter.
    panel._customUrlInput.value = DATASET_URL;
    panel._customUrlInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await waitFor(
        () =>
            panel._datasets?.some?.((d) => d.id === DATASET_URL) ||
            panel._datasetSection?.select?.value === DATASET_URL ||
            Array.from(panel._datasetSection?.select?.options || []).some((o) => o.value === DATASET_URL),
        20000,
        'dataset list populated from custom URL'
    );

    // 5. Select the uv3z dataset (single synthetic entry from OPeNDAP adapter).
    setSelect(panel._datasetSection.select, DATASET_URL);

    // 6. Wait for parameters + canonical-info enrichment. The currents
    //    pseudo-param appears once `_currentsPair` is detected; extents
    //    populate after the four ASCII endpoint fetches resolve. Allow up
    //    to 30s — through the proxy, axis enrichment can be slow.
    await waitFor(
        () => panel._currentsPair && Object.keys(panel._extents || {}).length >= 3,
        30000,
        'parameters + extents ready'
    );

    // 7. Pick the synthetic currents pseudo-param.
    setSelect(panel._paramSection.select, '__currents_uv__');
    await waitFor(() => panel._selectedParameter?.id === '__currents_uv__', 3000, 'currents pseudo-param selected');

    // 8. Pre-fill the Mediterranean ROI on the lat/lon sub-sliders + the
    //    recent 10-day time window. The panel's `_extentValues` holds
    //    user picks; per-axis entries also sync to the slider DOM via
    //    the entries' `apply()` setters when present. Falling back to
    //    direct assignment when those aren't exposed.
    if (panel._extentValues) {
        panel._extentValues.lat = { ...MEDITERRANEAN_ROI.lat };
        panel._extentValues.lon = { ...MEDITERRANEAN_ROI.lon };
    }
    // Time inputs.
    if (panel._timeStart?.input) panel._timeStart.input.value = TIME_WINDOW.start;
    if (panel._timeEnd?.input) panel._timeEnd.input.value = TIME_WINDOW.end;

    // Sync slider visuals to the new lat/lon values when the panel
    // exposes a refresh hook. Not all panel versions do, so guard.
    if (typeof panel._refreshExtentSliders === 'function') {
        panel._refreshExtentSliders();
    }
    if (typeof panel._positionTimeHandles === 'function') {
        panel._positionTimeHandles();
    }
    if (typeof panel._setStatus === 'function') {
        panel._setStatus(
            'Scenario "HYCOM uv3z currents" ready — review extents and click "Stream Currents" to begin streaming.',
            'info'
        );
    }

    log.info(
        `HYCOM uv3z scenario ready: dataset=${DATASET_URL}, ` +
            `lat=${MEDITERRANEAN_ROI.lat.min}..${MEDITERRANEAN_ROI.lat.max}, ` +
            `lon=${MEDITERRANEAN_ROI.lon.min}..${MEDITERRANEAN_ROI.lon.max}, ` +
            `time=${TIME_WINDOW.start}..${TIME_WINDOW.end}`
    );
}

export default { run };
