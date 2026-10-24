/**
 * GeotiffSubsetDialog.js - Subset… of a GeoTIFF row in the Import Data panel
 * (Kaveh: a dialog of its own, [4/8]): its area (latitude and longitude
 * boxes, or the data viewport's area by "Use the view"; a projected file's
 * too, read where it covers it and redrawn), the copy of the file it reads
 * (the full data or one of its overviews, each with its size there; the
 * finest that fits until one is picked), the step within that copy (a
 * picture's: blocks of step × step pixels averaged, a colour table's 1 pixel
 * in N), and the size that reads, live (geotiffImport.js subsetGeotiff). The step follows
 * the budget: never finer than the finest that keeps a frame within it, and
 * that one unless a coarser one is picked. A choice is the row's own.
 *
 * Returns a Promise resolving to the choice (subsetGeotiff's) on Apply, or
 * null on Cancel.
 *
 * @license MIT
 */
import { areaText, bytesText } from '../../data/import/gridArea.js';
import { geotiffArea, geotiffCopies, subsetGeotiff } from '../../data/import/geotiffImport.js';
import { LABEL, boxText, list, numberBox, setOptions, span } from './subsetFields.js';

/** A copy as a list names it: "full data", "overview 1:4" */
const copyName = (copy) => (copy.index === 0 ? 'full data' : `overview 1:${+copy.factor.toFixed(2)}`);

export class GeotiffSubsetDialog {
    /**
     * @param {Object} opts
     * @param {string} opts.fileName - Shown under the title
     * @param {Object} opts.row - A GeoTIFF row with a kind (geotiffImport.js geotiffRows, subsetGeotiff)
     * @param {() => ({west: number, east: number, south: number, north: number}|null)} [opts.view] - The data
     *   viewport's area ("Use the view" shows when given)
     * @returns {Promise<Object|null>} The choice (subsetGeotiff's), null on Cancel
     */
    static show({ fileName, row, view = null }) {
        return new Promise((resolve) => {
            const { grid } = row;
            const whole = geotiffArea(row);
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
            subTitle.textContent = `${row.label} — ${fileName}`;
            subTitle.style.cssText = 'font-size:12px;color:#888;margin-bottom:12px;';
            box.append(titleEl, subTitle);

            // ----- Area, copy, step: a label, then its fields -----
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

            // The file's copies, with their sizes over the area: only when it has overviews
            let copySel = null;
            const copyNote = span('');
            if (grid.copies.length > 1) {
                copySel = list('copy', []);
                line('Copy', copySel, copyNote);
            }

            const stepBox = numberBox('step', 'width:60px;');
            stepBox.step = '1';
            stepBox.min = '1';
            const finestNote = span('');
            // A picture's step: blocks averaged, or (a colour table's) 1 pixel in N
            if (row.kind !== 'picture') line('Step', span('1 value in', LABEL), stepBox, finestNote);
            else if (row.nearest) line('Step', span('1 pixel in', LABEL), stepBox, finestNote);
            else line('Step', span('blocks of', LABEL), stepBox, span('pixels a side, averaged', LABEL), finestNote);
            box.appendChild(form);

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
            resetBtn.title = 'The whole file, from the copy and at the step the budget allows';
            const cancelBtn = document.createElement('button');
            cancelBtn.className = 'prism-dialog-btn';
            cancelBtn.textContent = 'Cancel';
            const applyBtn = document.createElement('button');
            applyBtn.className = 'prism-dialog-btn primary';
            applyBtn.textContent = 'Apply';
            btnRow.append(resetBtn, cancelBtn, applyBtn);
            box.appendChild(btnRow);
            overlay.appendChild(box);

            /** The fields as the row reads now: the area, the copies there, the step, the sizes */
            function refresh() {
                now = subsetGeotiff(row, choice);
                const { area } = now;
                south.value = boxText(area.south);
                north.value = boxText(area.north);
                west.value = boxText(area.west);
                east.value = boxText(area.east);
                if (copySel) {
                    // Over the area asked for: each copy's size is what picking it reads
                    const copies = geotiffCopies(row, now.choice.area);
                    setOptions(
                        copySel,
                        copies.map((c) => [c.index, `${copyName(c)} · ${c.cols} × ${c.rows} · ${bytesText(c.bytes)}`])
                    );
                    copySel.value = String(now.copy.index);
                    const finest = subsetGeotiff(row, { ...choice, copy: undefined, step: null }).copy;
                    copyNote.textContent =
                        now.copy.index === finest.index ? 'finest that fits' : `finest that fits: ${copyName(finest)}`;
                }
                stepBox.value = String(now.step);
                finestNote.textContent =
                    now.step === now.finest ? 'finest that fits' : `finest that fits: ${now.finest}`;
                gridLine.textContent = grid.system.redraw
                    ? `${now.gridNote} · redrawn from ${grid.system.name}`
                    : now.gridNote;
                bytesLine.textContent = `a frame ${bytesText(now.frameBytes)} of ${bytesText(grid.budget)}`;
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
            // A copy picked stays; its step then follows the budget there
            copySel?.addEventListener('change', () => {
                choice = { ...choice, copy: +copySel.value, step: null };
                refresh();
            });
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

export default GeotiffSubsetDialog;
