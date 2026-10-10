/**
 * ColumnBindingDialog.js — manual column-binding modal for V2 importer.
 *
 * Shown when detectTrackingColumns can't fully classify a CSV/XLSX schema.
 * User picks which columns map to latitude / longitude / datetime / deviceId
 * and (optionally) which columns are quality-flag cells whose non-good
 * values should drop the row.
 *
 * Auto-detect results are used as pre-fill so users only confirm/adjust
 * what the heuristics missed — never start from zero. An import profile
 * (trackProfiles.js: neutral, or one of data/import-profiles/) pre-fills
 * the columns it names and brings its reading rules.
 *
 * Returns a Promise resolving to
 *   { columnMap, qualityFlagColumns, qualityFilterEnabled, profile }
 * on confirm, or null on cancel.
 *
 * @license MIT
 */
import { NEUTRAL_TRACK_PROFILE, profileColumns } from '../../data/import/trackProfiles.js';

const ROLE_LABELS = {
    latitude: 'Latitude',
    longitude: 'Longitude',
    datetime: 'Date/Time',
    deviceId: 'Device/Track ID',
    dataset: 'Group',
    altitude: 'Altitude',
    speed: 'Speed',
    direction: 'Direction',
};

/** One line of what a profile does beyond its columns. */
function profileRules(p) {
    const time = p.time?.format ? `${p.time.format} ` : '';
    const rules = [`times ${time}${p.time?.zone || 'UTC'}`];
    if (p.exclude?.length) rules.push(`${p.exclude.length} excluded areas`);
    if (p.altitude) rules.push(`altitude ${p.altitude.min}–${p.altitude.max} m`);
    rules.push(`group "${p.group}"`);
    return rules.join(' · ');
}

const REQUIRED_ROLES = ['latitude', 'longitude', 'datetime'];

export class ColumnBindingDialog {
    /**
     * @param {Object} opts
     * @param {string} [opts.title='Bind Columns'] - Dialog title
     * @param {string} [opts.fileName] - Shown under title for context
     * @param {string[]} opts.headers - Column names from the file
     * @param {Array<Array<string>>} [opts.preview=[]] - Rows for the 5-row preview table
     * @param {Object} [opts.detection={}] - Auto-detect result; detection.columnMap + detection.qualityFlagColumns are used as pre-fill
     * @param {Object[]} [opts.profiles] - Import profiles to offer (neutral first)
     * @param {Object} [opts.profile] - The one picked so far
     * @returns {Promise<{columnMap: Object, qualityFlagColumns: string[], qualityFilterEnabled: boolean,
     *   profile: Object} | null>}
     */
    static show({
        title = 'Columns & Profile',
        fileName,
        headers,
        preview = [],
        detection = {},
        profiles = [NEUTRAL_TRACK_PROFILE],
        profile = null,
    }) {
        return new Promise((resolve) => {
            const pre = detection.columnMap || {};
            const preQF = new Set(detection.qualityFlagColumns || []);
            let picked = profiles.find((p) => p.key === profile?.key) || profile || profiles[0];

            const overlay = document.createElement('div');
            overlay.className = 'prism-dialog-overlay';

            const box = document.createElement('div');
            box.className = 'prism-dialog-content';
            box.style.maxWidth = '720px';
            box.style.width = 'min(720px, 92vw)';
            box.style.maxHeight = '88vh';
            box.style.overflowY = 'auto';

            const titleEl = document.createElement('div');
            titleEl.className = 'prism-dialog-title';
            titleEl.textContent = title;
            box.appendChild(titleEl);

            if (fileName) {
                const subTitle = document.createElement('div');
                subTitle.className = 'prism-dialog-message';
                subTitle.textContent = fileName;
                subTitle.style.fontSize = '12px';
                subTitle.style.color = '#888';
                box.appendChild(subTitle);
            }

            // ----- Import profile -----
            const profileWrap = document.createElement('div');
            profileWrap.style.cssText =
                'display:grid;grid-template-columns:auto 1fr;gap:4px 12px;align-items:center;margin:12px 0 4px;';
            const profileLabel = document.createElement('label');
            profileLabel.textContent = 'Profile';
            profileLabel.style.cssText = 'color:#e0e0e0;font-size:13px;';
            const profileSel = document.createElement('select');
            profileSel.className = 'prism-binding-select prism-binding-profile';
            profileSel.style.cssText =
                'background:rgba(30,30,50,0.8);border:1px solid #333355;border-radius:3px;' +
                'color:#e0e0e0;padding:5px 8px;font-size:12px;width:100%;';
            profiles.forEach((p, i) => {
                const opt = document.createElement('option');
                opt.value = String(i);
                opt.textContent = p.label;
                profileSel.appendChild(opt);
            });
            profileSel.value = String(Math.max(0, profiles.indexOf(picked)));
            const profileHint = document.createElement('div');
            profileHint.style.cssText = 'grid-column:2;color:#888;font-size:11px;';
            profileHint.textContent = profileRules(picked);
            profileWrap.append(profileLabel, profileSel, profileHint);
            box.appendChild(profileWrap);

            // ----- Role dropdowns -----
            const rolesWrap = document.createElement('div');
            rolesWrap.style.cssText =
                'display:grid;grid-template-columns:auto 1fr;gap:8px 12px;align-items:center;margin:12px 0;';

            const selects = {};
            for (const role of Object.keys(ROLE_LABELS)) {
                const label = document.createElement('label');
                label.textContent = ROLE_LABELS[role] + (REQUIRED_ROLES.includes(role) ? ' *' : '');
                label.style.cssText = 'color:#e0e0e0;font-size:13px;';
                rolesWrap.appendChild(label);

                const sel = document.createElement('select');
                sel.className = 'prism-binding-select';
                sel.style.cssText =
                    'background:rgba(30,30,50,0.8);border:1px solid #333355;border-radius:3px;' +
                    'color:#e0e0e0;padding:5px 8px;font-size:12px;width:100%;';
                // Optional "-- None --" only for non-required roles
                if (!REQUIRED_ROLES.includes(role)) {
                    const opt = document.createElement('option');
                    opt.value = '';
                    opt.textContent = '— None —';
                    sel.appendChild(opt);
                }
                for (const h of headers) {
                    const opt = document.createElement('option');
                    opt.value = h;
                    opt.textContent = h;
                    sel.appendChild(opt);
                }
                // Pre-fill from detection
                if (pre[role] && headers.includes(pre[role])) {
                    sel.value = pre[role];
                } else if (REQUIRED_ROLES.includes(role)) {
                    sel.value = headers[0] || '';
                    sel.dataset.unset = 'true'; // flag to require explicit pick
                }
                sel.addEventListener('change', () => {
                    delete sel.dataset.unset;
                    updateConfirmState();
                });
                rolesWrap.appendChild(sel);
                selects[role] = sel;
            }
            box.appendChild(rolesWrap);

            // A profile pre-fills the columns it names that the file has
            const applyProfile = (p) => {
                picked = p;
                profileHint.textContent = profileRules(p);
                for (const [role, column] of Object.entries(profileColumns(p))) {
                    const sel = selects[role];
                    if (!sel || !headers.includes(column)) continue;
                    sel.value = column;
                    delete sel.dataset.unset;
                }
                updateConfirmState();
            };
            profileSel.addEventListener('change', () => applyProfile(profiles[+profileSel.value]));

            // ----- Quality-flag columns -----
            const qfSection = document.createElement('div');
            qfSection.style.cssText = 'margin:16px 0;padding:10px;background:rgba(0,0,0,0.25);border-radius:4px;';

            const qfTitle = document.createElement('div');
            qfTitle.textContent = 'Quality-flag columns';
            qfTitle.style.cssText = 'color:#4fc3f7;font-size:13px;margin-bottom:6px;';
            qfSection.appendChild(qfTitle);

            const qfHint = document.createElement('div');
            qfHint.style.cssText = 'color:#888;font-size:11px;margin-bottom:8px;';
            qfHint.innerHTML =
                'Rows whose flag value isn\'t <code style="color:#7fc97f;">0</code>, ' +
                '<code style="color:#7fc97f;">1</code>, <code style="color:#7fc97f;">good</code>, ' +
                'or <code style="color:#7fc97f;">valid</code> will be dropped.';
            qfSection.appendChild(qfHint);

            const qfToggle = document.createElement('label');
            qfToggle.style.cssText =
                'display:flex;align-items:center;gap:6px;color:#e0e0e0;font-size:12px;margin-bottom:8px;cursor:pointer;';
            const qfCb = document.createElement('input');
            qfCb.type = 'checkbox';
            qfCb.checked = true;
            qfToggle.appendChild(qfCb);
            qfToggle.appendChild(document.createTextNode('Filter rows by quality flags'));
            qfSection.appendChild(qfToggle);

            const qfList = document.createElement('div');
            qfList.style.cssText = 'display:flex;flex-wrap:wrap;gap:4px 12px;max-height:120px;overflow-y:auto;';
            const qfChecks = [];
            for (const h of headers) {
                const item = document.createElement('label');
                item.style.cssText =
                    'display:inline-flex;align-items:center;gap:4px;color:#ccc;font-size:11px;cursor:pointer;min-width:140px;';
                const cb = document.createElement('input');
                cb.type = 'checkbox';
                cb.dataset.header = h;
                cb.checked = preQF.has(h);
                item.appendChild(cb);
                item.appendChild(document.createTextNode(h));
                qfList.appendChild(item);
                qfChecks.push(cb);
            }
            qfSection.appendChild(qfList);
            box.appendChild(qfSection);

            // ----- Preview table -----
            if (preview && preview.length > 0) {
                const previewTitle = document.createElement('div');
                previewTitle.textContent = `Preview (${Math.min(preview.length, 5)} rows)`;
                previewTitle.style.cssText = 'color:#4fc3f7;font-size:12px;margin:12px 0 4px;';
                box.appendChild(previewTitle);

                const tableWrap = document.createElement('div');
                tableWrap.style.cssText = 'overflow:auto;max-height:160px;border:1px solid #252540;border-radius:3px;';

                const table = document.createElement('table');
                table.style.cssText = 'width:100%;border-collapse:collapse;font-size:11px;';
                const thead = document.createElement('thead');
                const thRow = document.createElement('tr');
                for (const h of headers) {
                    const th = document.createElement('th');
                    th.textContent = h;
                    th.style.cssText =
                        'background:rgba(30,30,50,0.8);color:#4fc3f7;padding:4px 6px;' +
                        'text-align:left;position:sticky;top:0;white-space:nowrap;';
                    thRow.appendChild(th);
                }
                thead.appendChild(thRow);
                table.appendChild(thead);

                const tbody = document.createElement('tbody');
                for (const row of preview.slice(0, 5)) {
                    const tr = document.createElement('tr');
                    for (let i = 0; i < headers.length; i++) {
                        const td = document.createElement('td');
                        const cell = row[i];
                        td.textContent = cell === null || cell === undefined ? '' : String(cell);
                        td.style.cssText =
                            'padding:3px 6px;color:#ccc;border-top:1px solid #252540;white-space:nowrap;';
                        tr.appendChild(td);
                    }
                    tbody.appendChild(tr);
                }
                table.appendChild(tbody);
                tableWrap.appendChild(table);
                box.appendChild(tableWrap);
            }

            // ----- Buttons -----
            const btnRow = document.createElement('div');
            btnRow.className = 'prism-dialog-buttons';

            const cancelBtn = document.createElement('button');
            cancelBtn.className = 'prism-dialog-btn';
            cancelBtn.textContent = 'Cancel';
            cancelBtn.addEventListener('click', () => close(null));
            btnRow.appendChild(cancelBtn);

            const confirmBtn = document.createElement('button');
            confirmBtn.className = 'prism-dialog-btn primary';
            confirmBtn.textContent = 'Import';
            confirmBtn.addEventListener('click', () => {
                const result = collectResult();
                if (result) close(result);
            });
            btnRow.appendChild(confirmBtn);
            box.appendChild(btnRow);
            overlay.appendChild(box);

            function collectResult() {
                const columnMap = {};
                for (const role of Object.keys(ROLE_LABELS)) {
                    const sel = selects[role];
                    const val = sel.value;
                    if (!val) continue; // allowed for optional roles
                    if (sel.dataset.unset === 'true') return null; // required but not picked
                    columnMap[role] = val;
                }
                // Required check
                for (const r of REQUIRED_ROLES) {
                    if (!columnMap[r]) return null;
                }
                const qualityFlagColumns = qfChecks.filter((cb) => cb.checked).map((cb) => cb.dataset.header);
                return {
                    columnMap,
                    qualityFlagColumns,
                    qualityFilterEnabled: qfCb.checked,
                    profile: picked,
                };
            }

            function updateConfirmState() {
                const hasAllRequired = REQUIRED_ROLES.every((r) => {
                    const s = selects[r];
                    return s.value && s.dataset.unset !== 'true';
                });
                confirmBtn.disabled = !hasAllRequired;
                confirmBtn.style.opacity = hasAllRequired ? '1' : '0.5';
                confirmBtn.style.cursor = hasAllRequired ? 'pointer' : 'not-allowed';
            }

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
            updateConfirmState();
            // Focus first unresolved required select (or first required)
            const firstUnset = REQUIRED_ROLES.map((r) => selects[r]).find((s) => s.dataset.unset === 'true');
            (firstUnset || selects[REQUIRED_ROLES[0]]).focus();
        });
    }
}

export default ColumnBindingDialog;
