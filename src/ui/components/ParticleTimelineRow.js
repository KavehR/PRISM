/**
 * ParticleTimelineRow.js - The particles' row on the timeline: the
 * "Currents" checkbox (the currents that moved them, when their dataset has
 * them: particleMetadata.currents) and the Size and Trail sliders, which are
 * Visualization Controls > Rendering's Point Size and Trail, kept in step
 * both ways. It acts on the particles dataset the timeline shows; the values
 * are the dataset's, which project files keep. Made once per page.
 */
import { DEFAULT_POINT_PX, DEFAULT_TRAIL_HOURS } from '../../layers/ParticleLayer.js';

const ROW_ID = 'particle-timeline-row';

/**
 * Make the row (once) and mount it; its changes go through `apply(dataset,
 * controlId, value)`. row.sync(dataset) shows that dataset's values and makes
 * it the one the row acts on (DatasetEventRouter, at each selection).
 * @param {Object} app
 * @param {(row: HTMLElement) => void} mount
 * @param {{apply: Function}} hooks
 * @returns {HTMLDivElement} The row
 */
export function particleTimelineRow(app, mount, { apply }) {
    let container = document.getElementById(ROW_ID);
    if (container) return container;
    container = document.createElement('div');
    container.id = ROW_ID;
    container.style.cssText = 'display:none;align-items:center;gap:10px;margin-left:16px;padding:8px 0 4px;';
    container.innerHTML = `
        <label class="currents-label" style="display:flex;align-items:center;gap:4px;cursor:pointer;color:#aaa;font-size:11px;white-space:nowrap;">
            <input type="checkbox" class="currents-cb" style="accent-color:#8cc8f5;cursor:pointer;width:14px;height:14px;">
            <span class="currents-name">Currents</span>
        </label>
        <span style="display:flex;align-items:center;gap:4px;">
            <span style="color:#888;font-size:11px;white-space:nowrap;">Size</span>
            <input type="range" class="size-slider" min="1" max="90" value="${DEFAULT_POINT_PX}" step="1"
                   style="min-width:40px;flex:1;accent-color:#f768a1;cursor:pointer;">
            <span class="size-val" style="color:#aaa;font-size:11px;min-width:36px;">${DEFAULT_POINT_PX} px</span>
        </span>
        <span style="display:flex;align-items:center;gap:4px;">
            <span style="color:#888;font-size:11px;white-space:nowrap;">Trail</span>
            <input type="range" class="trail-slider" min="0" max="240" value="${DEFAULT_TRAIL_HOURS}" step="1"
                   style="min-width:40px;flex:1;accent-color:#f768a1;cursor:pointer;">
            <span class="trail-val" style="color:#aaa;font-size:11px;min-width:36px;">${DEFAULT_TRAIL_HOURS} h</span>
        </span>
    `;
    const currentsLabel = container.querySelector('.currents-label');
    const currentsName = container.querySelector('.currents-name');
    const checkbox = container.querySelector('.currents-cb');
    const size = container.querySelector('.size-slider');
    const sizeVal = container.querySelector('.size-val');
    const trail = container.querySelector('.trail-slider');
    const trailVal = container.querySelector('.trail-val');
    const sizeText = (px) => `${px} px`;
    const trailText = (hours) => (hours === 0 ? 'Off' : `${hours} h`);
    let target = null; // the dataset the row acts on

    checkbox.addEventListener('change', () => {
        if (target) apply(target, 'currents', checkbox.checked);
    });
    size.addEventListener('input', () => {
        const px = parseInt(size.value);
        sizeVal.textContent = sizeText(px);
        if (target) apply(target, 'point_size', px);
    });
    trail.addEventListener('input', () => {
        const hours = parseInt(trail.value);
        trailVal.textContent = trailText(hours);
        if (target) apply(target, 'trail_hours', hours);
    });

    container.sync = (dataset) => {
        target = dataset ?? target;
        if (!target) return;
        const vis = target.visualization || {};
        const currents = target.particleMetadata?.currents;
        currentsLabel.style.display = currents ? 'flex' : 'none';
        currentsName.textContent = currents?.label || 'Currents';
        currentsLabel.title = currents?.title || '';
        checkbox.checked = !!vis.currents;
        const px = vis.pointSize ?? DEFAULT_POINT_PX;
        size.value = px;
        sizeVal.textContent = sizeText(px);
        const hours = vis.trailHours ?? DEFAULT_TRAIL_HOURS;
        trail.value = hours;
        trailVal.textContent = trailText(hours);
    };
    container.shows = () => target;

    mount(container);
    return container;
}

/** The row shows the dataset's values again, when it acts on that dataset (a control changed elsewhere). */
export function syncParticleTimelineRow(dataset) {
    const row = typeof document !== 'undefined' ? document.getElementById(ROW_ID) : null;
    if (row?.shows?.() === dataset) row.sync(dataset);
}
