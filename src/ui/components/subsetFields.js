/**
 * subsetFields.js - What the Subset… dialogs share (NetcdfSubsetDialog,
 * GeotiffSubsetDialog): their field styles, number boxes, lists and hints.
 *
 * @license MIT
 */

export const FIELD =
    'background:rgba(30,30,50,0.8);border:1px solid #333355;border-radius:3px;' +
    'color:#e0e0e0;padding:5px 8px;font-size:12px;';
export const LABEL = 'color:#e0e0e0;font-size:13px;';
export const HINT = 'color:#888;font-size:11px;';

/** A number as a box shows it: up to 4 decimals */
export const boxText = (v) => String(+v.toFixed(4));

export function span(text, css = HINT) {
    const el = document.createElement('span');
    el.textContent = text;
    el.style.cssText = css;
    return el;
}

export function numberBox(name, css = 'width:90px;') {
    const input = document.createElement('input');
    input.type = 'number';
    input.step = 'any';
    input.name = name;
    input.style.cssText = FIELD + css;
    return input;
}

/** A list of [value, label] options */
export function list(name, options) {
    const sel = document.createElement('select');
    sel.name = name;
    sel.style.cssText = FIELD;
    setOptions(sel, options);
    return sel;
}

/** A list's options replaced by [value, label] pairs */
export function setOptions(sel, options) {
    sel.replaceChildren(
        ...options.map(([value, label]) => {
            const opt = document.createElement('option');
            opt.value = String(value);
            opt.textContent = label;
            return opt;
        })
    );
}
