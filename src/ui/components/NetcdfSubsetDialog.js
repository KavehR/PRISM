/**
 * NetcdfSubsetDialog.js - Subset… of a NetCDF row in the Import Data panel:
 * its area (latitude and longitude boxes, or the data viewport's area by
 * "Use the view"), its levels and times (lists of the file's own), its
 * step, and the size that reads, live (netcdfImport.js subsetRow). The step
 * follows the budget: never finer than the finest that keeps a frame within
 * it, and that one unless a coarser one is picked.
 *
 * Returns a Promise resolving to the choice (subsetRow's) on Apply, or null
 * on Cancel.
 *
 * @license MIT
 */
import { areaText, bytesText, levelText, subsetRow, timeText } from '../../data/import/netcdfImport.js';

const FIELD =
    'background:rgba(30,30,50,0.8);border:1px solid #333355;border-radius:3px;' +
    'color:#e0e0e0;padding:5px 8px;font-size:12px;';
const LABEL = 'color:#e0e0e0;font-size:13px;';
const HINT = 'color:#888;font-size:11px;';

/** A number as a box shows it: up to 4 decimals */
const boxText = (v) => String(+v.toFixed(4));

function span(text, css = HINT) {
    const el = document.createElement('span');
    el.textContent = text;
    el.style.cssText = css;
    return el;
}

function numberBox(name, css = 'width:90px;') {
    const input = document.createElement('input');
    input.type = 'number';
    input.step = 'any';
    input.name = name;
    input.style.cssText = FIELD + css;
    return input;
}

/** A list of [value, label] options */
function list(name, options) {
    const sel = document.createElement('select');
    sel.name = name;
    sel.style.cssText = FIELD;
    for (const [value, label] of options) {
        const opt = document.createElement('option');
        opt.value = String(value);
        opt.textContent = label;
        sel.appendChild(opt);
    }
    return sel;
}

export class NetcdfSubsetDialog {
    /**
     * @param {Object} opts
     * @param {string} opts.fileName - Shown under the title
     * @param {Object} opts.row - A NetCDF row with a kind (netcdfImport.js netcdfRows, subsetRow)
     * @param {() => ({west: number, east: number, south: number, north: number}|null)} [opts.view] - The data
     *   viewport's area ("Use the view" shows when given)
     * @returns {Promise<Object|null>} The choice (subsetRow's), null on Cancel
     */
    static show({ fileName, row, view = null }) {
        return new Promise((resolve) => {
            const { grid } = row;
            const whole = subsetRow(row, {}).choice.area;
            let choice = { ...row.choice };
            let now = row; // the row as chosen so far

            const overlay = document.createElement('div');
            overlay.className = 'prism-dialog-overlay';
            const box = document.createElement('div');
            box.className = 'prism-dialog-content';
            box.style.maxWidth = '560px';
            box.style.width = 'min(560px, 92vw)';

            const titleEl = document.createElement('div');
            titleEl.className = 'prism-dialog-title';
            titleEl.textContent = 'Subset';
            const subTitle = document.createElement('div');
            subTitle.className = 'prism-dialog-message';
            subTitle.textContent = `${row.variable} — ${fileName}`;
            subTitle.style.cssText = 'font-size:12px;color:#888;margin-bottom:12px;';
            box.append(titleEl, subTitle);

            // ----- Area, levels, times, step: a label, then its fields -----
            const form = document.createElement('div');
            form.style.cssText = 'display:grid;grid-template-columns:auto 1fr;gap:8px 12px;align-items:center;';
            const line = (label, ...fields) => {
                const labelEl = document.createElement('label');
                labelEl.textContent = label;
                labelEl.style.cssText = LABEL;
                const right = document.createElement('div');
                right.style.cssText = 'display:flex;align-items:center;gap:6px;flex-wrap:wrap;';
                right.append(...fields);
                form.append(labelEl, right);
            };

            const south = numberBox('south');
            const north = numberBox('north');
            const west = numberBox('west');
            const east = numberBox('east');
            line('Latitude', south, span('–'), north, span('°N'));
            line('Longitude', west, span('–'), east, span('°E'));
            const viewNote = span('');
            const fileNote = span(`the file: ${areaText(whole)}`);
            let viewBtn = null;
            if (view) {
                viewBtn = document.createElement('button');
                viewBtn.className = 'prism-dialog-btn';
                viewBtn.textContent = 'Use the view';
                viewBtn.title = "The data viewport's area, within the file's";
                line('', viewBtn, fileNote, viewNote);
            } else {
                line('', fileNote);
            }

            // Levels top first (down a depth axis: its smaller values), by index in the file
            let top = null;
            let bottom = null;
            if (grid.depth) {
                const { values, vertical } = grid.depth;
                const key = (k) => (vertical.down ? values[k] : -values[k]);
                const order = Array.from(values.keys()).sort((a, b) => key(a) - key(b));
                const options = order.map((k) => [k, levelText(values[k], vertical)]);
                top = list('top', options);
                bottom = list('bottom', options);
                line(vertical.down ? 'Depth' : 'Height', top, span('–'), bottom);
            }

            // Times in time order, by position
            let from = null;
            let to = null;
            if (grid.time?.ms.length > 1) {
                const options = grid.time.ms.map((ms, i) => [i, timeText(ms)]);
                from = list('from', options);
                to = list('to', options);
                line('Time', from, span('–'), to);
            }

            const stepBox = numberBox('step', 'width:60px;');
            stepBox.step = '1';
            stepBox.min = '1';
            const finestNote = span('');
            line('Step', span('1 value in', LABEL), stepBox, finestNote);
            box.appendChild(form);

            // Other dimensions stay at their first index
            if (grid.extras.length) {
                const extrasEl = span(grid.extras.join(' · '));
                extrasEl.style.display = 'block';
                extrasEl.style.marginTop = '10px';
                box.appendChild(extrasEl);
            }

            // ----- What it reads -----
            const sizeEl = document.createElement('div');
            sizeEl.className = 'prism-subset-size';
            sizeEl.style.cssText = 'margin:14px 0 18px;color:#ccc;font-size:12px;line-height:1.6;';
            const gridLine = document.createElement('div');
            const bytesLine = document.createElement('div');
            sizeEl.append(gridLine, bytesLine);
            box.appendChild(sizeEl);

            // ----- Buttons -----
            const btnRow = document.createElement('div');
            btnRow.className = 'prism-dialog-buttons';
            const resetBtn = document.createElement('button');
            resetBtn.className = 'prism-dialog-btn';
            resetBtn.textContent = 'Reset';
            resetBtn.title = 'The whole grid, at the step the budget allows';
            const cancelBtn = document.createElement('button');
            cancelBtn.className = 'prism-dialog-btn';
            cancelBtn.textContent = 'Cancel';
            const applyBtn = document.createElement('button');
            applyBtn.className = 'prism-dialog-btn primary';
            applyBtn.textContent = 'Apply';
            btnRow.append(resetBtn, cancelBtn, applyBtn);
            box.appendChild(btnRow);
            overlay.appendChild(box);

            /** The fields as the row reads now: the nodes found, the step, the sizes */
            function refresh() {
                now = subsetRow(row, choice);
                const { area, levels, times } = now.choice;
                south.value = boxText(area.south);
                north.value = boxText(area.north);
                west.value = boxText(area.west);
                east.value = boxText(area.east);
                if (top) {
                    const [a, b] = levels.map((d) => grid.depth.values.indexOf(d));
                    const shallowFirst = grid.depth.vertical.down ? levels[0] <= levels[1] : levels[0] >= levels[1];
                    top.value = String(shallowFirst ? a : b);
                    bottom.value = String(shallowFirst ? b : a);
                }
                if (from) {
                    from.value = String(grid.time.ms.indexOf(times[0]));
                    to.value = String(grid.time.ms.indexOf(times[1]));
                }
                stepBox.value = String(now.step);
                finestNote.textContent =
                    now.step === now.finest ? 'finest that fits' : `finest that fits: ${now.finest}`;
                gridLine.textContent = [now.gridNote, now.timeNote].filter(Boolean).join(' · ');
                bytesLine.textContent =
                    `a frame ${bytesText(now.frameBytes)} of ${bytesText(grid.budget)}` +
                    ` · ≈ ${bytesText(now.bytes)} in all`;
            }

            const commitArea = () => {
                const [w, e, s, n] = [west, east, south, north].map((input) => parseFloat(input.value));
                viewNote.textContent = '';
                // A box left empty or not a number: the fields as they were
                if ([w, e, s, n].every(Number.isFinite)) {
                    choice = { ...choice, area: { west: w, east: e, south: s, north: n } };
                }
                refresh();
            };
            for (const input of [south, north, west, east]) {
                input.addEventListener('change', commitArea);
                input.addEventListener('keydown', (e) => {
                    if (e.key === 'Enter') commitArea();
                });
            }
            const commitLevels = () => {
                choice = { ...choice, levels: [+top.value, +bottom.value].map((k) => grid.depth.values[k]) };
                refresh();
            };
            top?.addEventListener('change', commitLevels);
            bottom?.addEventListener('change', commitLevels);
            const commitTimes = () => {
                choice = { ...choice, times: [+from.value, +to.value].map((i) => grid.time.ms[i]) };
                refresh();
            };
            from?.addEventListener('change', commitTimes);
            to?.addEventListener('change', commitTimes);

            // A step coarser than the finest that fits stays; a finer one: the finest, which then follows
            const commitStep = () => {
                const step = parseInt(stepBox.value, 10);
                if (step >= 1) choice = { ...choice, step: step > now.finest ? step : null };
                refresh();
            };
            stepBox.addEventListener('change', commitStep);
            stepBox.addEventListener('keydown', (e) => {
                if (e.key === 'Enter') commitStep();
            });

            viewBtn?.addEventListener('click', () => {
                const v = view();
                const area = v && {
                    west: Math.max(v.west, whole.west),
                    east: Math.min(v.east, whole.east),
                    south: Math.max(v.south, whole.south),
                    north: Math.min(v.north, whole.north),
                };
                if (!area || area.west > area.east || area.south > area.north) {
                    viewNote.textContent = v ? 'the view lies outside the file' : 'no view to use';
                    return;
                }
                viewNote.textContent = '';
                choice = { ...choice, area };
                refresh();
            });
            resetBtn.addEventListener('click', () => {
                choice = {};
                viewNote.textContent = '';
                refresh();
            });
            cancelBtn.addEventListener('click', () => close(null));
            applyBtn.addEventListener('click', () => close(now.choice));

            function close(value) {
                overlay.remove();
                document.removeEventListener('keydown', onKey);
                resolve(value);
            }
            function onKey(e) {
                if (e.key === 'Escape') close(null);
            }
            document.addEventListener('keydown', onKey);

            document.body.appendChild(overlay);
            refresh();
            south.focus();
        });
    }
}

export default NetcdfSubsetDialog;
