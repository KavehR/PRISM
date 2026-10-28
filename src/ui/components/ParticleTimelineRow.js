/**
 * ParticleTimelineRow.js - The particles' row on the timeline: the
 * "Currents" checkbox (the currents that moved them, when their dataset has
 * them: particleMetadata.currents) and the Size, Dead size, Trail and Width
 * sliders, which are Visualization Controls > Rendering's Point Size, Dead
 * Size, Trail and Trail Width, kept in step both ways. It acts on the
 * particles dataset the timeline shows; the values are the dataset's, which
 * project files keep. Made once per page.
 */
import {
    DEFAULT_DEAD_PX,
    DEFAULT_POINT_PX,
    DEFAULT_TRAIL_HOURS,
    DEFAULT_TRAIL_WIDTH,
} from '../../layers/ParticleLayer.js';

const ROW_ID = 'particle-timeline-row';

// Each slider: its control (ParticleLayer's bridge), the dataset value it shows, its default and text
const SLIDERS = [
    { cls: 'size', control: 'point_size', key: 'pointSize', fallback: DEFAULT_POINT_PX, text: (v) => `${v} px` },
    { cls: 'dead', control: 'dead_size', key: 'deadSize', fallback: DEFAULT_DEAD_PX, text: (v) => `${v} px` },
    {
        cls: 'trail',
        control: 'trail_hours',
        key: 'trailHours',
        fallback: DEFAULT_TRAIL_HOURS,
        text: (v) => (v === 0 ? 'Off' : `${v} h`),
    },
    { cls: 'width', control: 'trail_width', key: 'trailWidth', fallback: DEFAULT_TRAIL_WIDTH, text: (v) => `${v} px` },
];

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
    const slider = (cls, label, min, max, step, value, text) => `
        <span style="display:flex;align-items:center;gap:4px;">
            <span style="color:#888;font-size:11px;white-space:nowrap;">${label}</span>
            <input type="range" class="${cls}-slider" min="${min}" max="${max}" value="${value}" step="${step}"
                   style="min-width:40px;flex:1;accent-color:#f768a1;cursor:pointer;">
            <span class="${cls}-val" style="color:#aaa;font-size:11px;min-width:36px;">${text}</span>
        </span>`;
    container.innerHTML = `
        <label class="currents-label" style="display:flex;align-items:center;gap:4px;cursor:pointer;color:#aaa;font-size:11px;white-space:nowrap;">
            <input type="checkbox" class="currents-cb" style="accent-color:#8cc8f5;cursor:pointer;width:14px;height:14px;">
            <span class="currents-name">Currents</span>
        </label>
        ${slider('size', 'Size', 1, 90, 1, DEFAULT_POINT_PX, `${DEFAULT_POINT_PX} px`)}
        ${slider('dead', 'Dead size', 1, 90, 1, DEFAULT_DEAD_PX, `${DEFAULT_DEAD_PX} px`)}
        ${slider('trail', 'Trail', 0, 240, 1, DEFAULT_TRAIL_HOURS, `${DEFAULT_TRAIL_HOURS} h`)}
        ${slider('width', 'Width', 1, 10, 0.5, DEFAULT_TRAIL_WIDTH, `${DEFAULT_TRAIL_WIDTH} px`)}
    `;
    const currentsLabel = container.querySelector('.currents-label');
    const currentsName = container.querySelector('.currents-name');
    const checkbox = container.querySelector('.currents-cb');
    let target = null; // the dataset the row acts on

    checkbox.addEventListener('change', () => {
        if (target) apply(target, 'currents', checkbox.checked);
    });
    for (const s of SLIDERS) {
        const input = container.querySelector(`.${s.cls}-slider`);
        const shown = container.querySelector(`.${s.cls}-val`);
        input.addEventListener('input', () => {
            const value = parseFloat(input.value);
            shown.textContent = s.text(value);
            if (target) apply(target, s.control, value);
        });
    }

    container.sync = (dataset) => {
        target = dataset ?? target;
        if (!target) return;
        const vis = target.visualization || {};
        const currents = target.particleMetadata?.currents;
        currentsLabel.style.display = currents ? 'flex' : 'none';
        currentsName.textContent = currents?.label || 'Currents';
        currentsLabel.title = currents?.title || '';
        checkbox.checked = !!vis.currents;
        for (const s of SLIDERS) {
            const value = vis[s.key] ?? s.fallback;
            container.querySelector(`.${s.cls}-slider`).value = value;
            container.querySelector(`.${s.cls}-val`).textContent = s.text(value);
        }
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
