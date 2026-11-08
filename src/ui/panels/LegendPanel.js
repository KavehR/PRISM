/**
 * LegendPanel.js — Map legend of the vector-feature styles, with real-time
 * hover highlight.
 *
 * Shows every style of the listed style files (data/styles, featureStyles.js)
 * by category: a canvas-drawn symbol, the style's label and description; the
 * files' credits in the footer. Earthquake styles show the magnitude ramp of
 * their dataset (its own stops once its layer reports them, else the
 * default). When the user hovers a feature in the 3D viewport, its style's
 * entry highlights (synchronized with the tooltip bubble via EventBus).
 *
 * Dockable panel: Windows > "Legend" (shortcut 7 or Ctrl+Shift+7).
 *
 * @license MIT
 */

import { createLogger } from '../../utils/Logger.js';
import { eventBus } from '../../utils/EventBus.js';
import { styleFiles, styleKey } from '../../data/featureStyles.js';
import { MAGNITUDE_RAMP, rampColour } from '../../utils/gradientRamp.js';

const log = createLogger('LegendPanel');

/** The symbol a style shows: its own legend symbol, else its decoration, fill, points or line. */
function legendSymbol(style) {
    if (style.legendSymbol) return style.legendSymbol;
    if (style.seismicity) return 'magnitude';
    if (style.decor && style.decor !== 'none') return style.decor;
    if (style.fill) return 'fill';
    if (style.pointSize) return 'circle';
    return 'line';
}

// ============================================================================
// Symbol drawing (canvas)
// ============================================================================

function _parseColor(hex) {
    if (typeof hex !== 'string') return [128, 128, 128];
    const m = hex.match(/^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i);
    if (!m) return [128, 128, 128];
    return [parseInt(m[1], 16), parseInt(m[2], 16), parseInt(m[3], 16)];
}

function _roundRect(ctx, x, y, w, h, r) {
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.lineTo(x + w - r, y);
    ctx.quadraticCurveTo(x + w, y, x + w, y + r);
    ctx.lineTo(x + w, y + h - r);
    ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
    ctx.lineTo(x + r, y + h);
    ctx.quadraticCurveTo(x, y + h, x, y + h - r);
    ctx.lineTo(x, y + r);
    ctx.quadraticCurveTo(x, y, x + r, y);
    ctx.closePath();
}

/**
 * @param {string} symbol - legendSymbol()
 * @param {Object[]} [ramp] - Magnitude-ramp stops ('magnitude' symbol)
 */
function _drawSymbol(ctx, symbol, color, weight, x, y, w, h, ramp) {
    const cx = x + w / 2,
        cy = y + h / 2;

    // Contrasting background: light for dark symbols, dark for bright symbols
    const rgb = _parseColor(color);
    const lum = (rgb[0] * 0.299 + rgb[1] * 0.587 + rgb[2] * 0.114) / 255;
    const bgColor = lum < 0.45 ? 'rgba(200, 210, 220, 0.85)' : 'rgba(30, 30, 50, 0.85)';
    ctx.fillStyle = bgColor;
    _roundRect(ctx, x + 1, y + 1, w - 2, h - 2, 3);
    ctx.fill();

    ctx.strokeStyle = color;
    ctx.fillStyle = color;
    ctx.lineWidth = weight || 1.5;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    switch (symbol) {
        case 'tooth': {
            // Line with filled triangular teeth
            ctx.beginPath();
            ctx.moveTo(x + 4, cy);
            ctx.lineTo(x + w - 4, cy);
            ctx.stroke();
            const spacing = (w - 8) / 3;
            for (let i = 0; i < 3; i++) {
                const tx = x + 6 + spacing * i + spacing / 2;
                ctx.beginPath();
                ctx.moveTo(tx - 3, cy);
                ctx.lineTo(tx, cy - 6);
                ctx.lineTo(tx + 3, cy);
                ctx.closePath();
                ctx.fill();
            }
            break;
        }
        case 'tick': {
            // Line with perpendicular ticks
            ctx.beginPath();
            ctx.moveTo(x + 4, cy);
            ctx.lineTo(x + w - 4, cy);
            ctx.stroke();
            const spacing = (w - 8) / 4;
            for (let i = 1; i <= 3; i++) {
                const tx = x + 4 + spacing * i;
                ctx.beginPath();
                ctx.moveTo(tx, cy);
                ctx.lineTo(tx, cy - 5);
                ctx.stroke();
            }
            break;
        }
        case 'half-arrow': {
            // Line with half-arrows
            ctx.beginPath();
            ctx.moveTo(x + 4, cy);
            ctx.lineTo(x + w - 4, cy);
            ctx.stroke();
            const mid = cx;
            ctx.beginPath();
            ctx.moveTo(mid - 4, cy - 4);
            ctx.lineTo(mid + 2, cy);
            ctx.moveTo(mid - 4, cy + 4);
            ctx.lineTo(mid + 2, cy);
            ctx.stroke();
            break;
        }
        case 'chevron-out': {
            // Line with outward V arrows
            ctx.beginPath();
            ctx.moveTo(x + 4, cy);
            ctx.lineTo(x + w - 4, cy);
            ctx.stroke();
            ctx.beginPath();
            ctx.moveTo(cx, cy);
            ctx.lineTo(cx + 5, cy - 5);
            ctx.moveTo(cx, cy);
            ctx.lineTo(cx + 5, cy + 5);
            ctx.stroke();
            break;
        }
        case 'chevron-in': {
            // Line with inward V arrows
            ctx.beginPath();
            ctx.moveTo(x + 4, cy);
            ctx.lineTo(x + w - 4, cy);
            ctx.stroke();
            ctx.beginPath();
            ctx.moveTo(cx + 5, cy - 5);
            ctx.lineTo(cx, cy);
            ctx.moveTo(cx + 5, cy + 5);
            ctx.lineTo(cx, cy);
            ctx.stroke();
            break;
        }
        case 'spread': {
            // Double outward arrows (spreading ridge)
            ctx.beginPath();
            ctx.moveTo(cx, cy);
            ctx.lineTo(cx - 10, cy);
            ctx.moveTo(cx, cy);
            ctx.lineTo(cx + 10, cy);
            ctx.stroke();
            // Arrowheads
            ctx.beginPath();
            ctx.moveTo(cx - 10, cy);
            ctx.lineTo(cx - 6, cy - 3);
            ctx.moveTo(cx - 10, cy);
            ctx.lineTo(cx - 6, cy + 3);
            ctx.moveTo(cx + 10, cy);
            ctx.lineTo(cx + 6, cy - 3);
            ctx.moveTo(cx + 10, cy);
            ctx.lineTo(cx + 6, cy + 3);
            ctx.stroke();
            break;
        }
        case 'fill': {
            // Filled rectangle (geological domain)
            ctx.globalAlpha = 0.5;
            ctx.fillRect(x + 6, cy - 5, w - 12, 10);
            ctx.globalAlpha = 1.0;
            ctx.strokeRect(x + 6, cy - 5, w - 12, 10);
            break;
        }
        case 'triangle': {
            // Filled triangle (volcano)
            ctx.beginPath();
            ctx.moveTo(cx, cy - 6);
            ctx.lineTo(cx - 5, cy + 4);
            ctx.lineTo(cx + 5, cy + 4);
            ctx.closePath();
            ctx.fill();
            break;
        }
        case 'circle': {
            // Filled circle (point feature)
            ctx.beginPath();
            ctx.arc(cx, cy, 4, 0, Math.PI * 2);
            ctx.fill();
            break;
        }
        case 'magnitude': {
            // The magnitude ramp, small (left) to great (right) earthquakes
            const x0 = x + 4;
            const span = w - 8;
            for (let i = 0; i < span; i++) {
                const [r, g, b] = rampColour(ramp || MAGNITUDE_RAMP.stops, i / (span - 1));
                ctx.fillStyle = `rgb(${r}, ${g}, ${b})`;
                ctx.fillRect(x0 + i, cy - 4, 1, 8);
            }
            break;
        }
        case 'line': {
            // Plain line
            ctx.beginPath();
            ctx.moveTo(x + 4, cy);
            ctx.lineTo(x + w - 4, cy);
            ctx.stroke();
            break;
        }
    }
}

// ============================================================================
// Panel
// ============================================================================

export class LegendPanel {
    constructor(container) {
        this.container = container;
        this.visible = false;
        this._highlightKey = null;
        this._entryElements = {}; // style key → row element
        this._symbols = {}; // style key → {canvas, style}: rows drawn again when their ramp changes
        this._ramps = new Map(); // style key → magnitude-ramp stops its dataset reported

        this._createPanel();
        this._bindEvents();
        /** Resolves once the legend shows the style files. */
        this.ready = this._buildLegend();

        // Dockable panel interface
        this.panelId = 'legend-panel';
        this.panelElement = this.panel;
        this.dockWidth = 320;
        this.dockHeight = 500;
        this.minWidth = 260;
        this.minHeight = 200;

        log.info('LegendPanel created');
    }

    _createPanel() {
        this.panel = document.createElement('div');
        this.panel.id = 'legend-panel';
        this.panel.className = 'prism-panel legend-panel';
        this.panel.style.cssText = `
            position: fixed; top: 100px; right: 20px;
            width: 310px; max-height: 75vh;
            background: rgba(12, 12, 24, 0.94);
            border: 1px solid #2a2a44;
            border-radius: 6px;
            display: none; flex-direction: column;
            z-index: 1001;
            box-shadow: 0 6px 24px rgba(0, 0, 0, 0.5);
            backdrop-filter: blur(12px);
            font-family: 'Play', sans-serif;
            font-size: 13px;
            overflow: hidden;
        `;

        // Header
        const header = document.createElement('div');
        header.style.cssText = `
            display: flex; align-items: center; justify-content: space-between;
            padding: 10px 14px;
            background: rgba(20, 20, 40, 0.9);
            border-bottom: 1px solid #2a2a44;
            cursor: move;
        `;
        header.innerHTML = `
            <span style="color:#80cbc4; font-size:15px; font-weight:600; letter-spacing:0.5px;">
                Legend
            </span>
        `;
        const closeBtn = document.createElement('span');
        closeBtn.textContent = '×';
        closeBtn.className = 'outliner-close-btn';
        closeBtn.style.cssText = 'color:#888; font-size:18px; cursor:pointer; padding:0 4px;';
        closeBtn.addEventListener('click', () => this.hide());
        header.appendChild(closeBtn);
        this.headerElement = header;
        this.panel.appendChild(header);

        // Scrollable body
        this._body = document.createElement('div');
        this._body.style.cssText = `
            overflow-y: auto; flex: 1;
            padding: 8px 0;
            scrollbar-width: thin;
            scrollbar-color: #333355 transparent;
        `;
        this.panel.appendChild(this._body);

        // Attribution footer: the style files' credits
        this._footer = document.createElement('div');
        this._footer.style.cssText = `
            padding: 6px 14px;
            border-top: 1px solid #2a2a44;
            color: #556;
            font-size: 10px;
            font-style: italic;
            text-align: center;
        `;
        this.panel.appendChild(this._footer);

        this.container.appendChild(this.panel);
    }

    async _buildLegend() {
        const files = await styleFiles();
        this._body.innerHTML = '';
        this._entryElements = {};
        this._symbols = {};

        for (const file of files) {
            for (const cat of file.categories) {
                // Category header
                const catEl = document.createElement('div');
                catEl.style.cssText = `
                    padding: 6px 14px 3px;
                    color: #80cbc4;
                    font-size: 11px;
                    font-weight: 600;
                    text-transform: uppercase;
                    letter-spacing: 1.2px;
                    margin-top: 4px;
                `;
                catEl.textContent = cat.title;
                this._body.appendChild(catEl);

                for (const key of cat.styles) {
                    const style = file.styles[key];
                    if (style) this._body.appendChild(this._entryRow(key, style));
                }
            }
        }
        this._footer.textContent = files
            .map((f) => f.credits)
            .filter(Boolean)
            .join(' · ');
    }

    /** A legend row: the style's symbol, label and description. */
    _entryRow(key, style) {
        const row = document.createElement('div');
        row.style.cssText = `
            display: flex; align-items: center; gap: 8px;
            padding: 4px 14px;
            transition: background 0.2s, box-shadow 0.2s;
            border-left: 3px solid transparent;
            cursor: default;
        `;
        row.dataset.legendKey = key;

        // Symbol canvas
        const canvas = document.createElement('canvas');
        canvas.width = 44;
        canvas.height = 18;
        canvas.style.cssText = 'flex-shrink:0; image-rendering:auto;';
        this._symbols[key] = { canvas, style };
        this._drawEntry(key);
        row.appendChild(canvas);

        // Label + description
        const textDiv = document.createElement('div');
        textDiv.style.cssText = 'flex:1; min-width:0;';
        const labelEl = document.createElement('div');
        labelEl.style.cssText = `color:#ddd; font-size:12px; white-space:nowrap; overflow:hidden; text-overflow:ellipsis;`;
        labelEl.textContent = style.label || key;
        textDiv.appendChild(labelEl);
        if (style.description) {
            const descEl = document.createElement('div');
            descEl.style.cssText = 'color:#667; font-size:10px; line-height:1.3; margin-top:1px;';
            descEl.textContent = style.description;
            textDiv.appendChild(descEl);
        }
        row.appendChild(textDiv);

        this._entryElements[key] = row;
        return row;
    }

    _drawEntry(key) {
        const entry = this._symbols[key];
        if (!entry) return;
        const { canvas, style } = entry;
        const symbol = legendSymbol(style);
        const ctx = canvas.getContext('2d');
        ctx.clearRect(0, 0, canvas.width, canvas.height);
        const color = symbol === 'fill' ? style.fill : style.color;
        _drawSymbol(ctx, symbol, color, style.width, 0, 0, canvas.width, canvas.height, this._ramps.get(key));
    }

    _bindEvents() {
        // Hover from the tooltip provider: the entry of the hovered layer's style
        eventBus.on('geotectonic:hover', ({ layerName }) => {
            this._setHighlight(styleKey(layerName) || null);
        });
        eventBus.on('geotectonic:hover:clear', () => {
            this._setHighlight(null);
        });
        // An earthquake layer's magnitude ramp (null: its dataset went)
        eventBus.on('geotectonic:ramp', ({ layerName, stops }) => {
            const key = styleKey(layerName);
            if (stops?.length) this._ramps.set(key, stops);
            else this._ramps.delete(key);
            this._drawEntry(key);
        });
    }

    _setHighlight(key) {
        if (key === this._highlightKey) return;

        // Clear previous
        if (this._highlightKey && this._entryElements[this._highlightKey]) {
            const el = this._entryElements[this._highlightKey];
            el.style.background = 'transparent';
            el.style.borderLeftColor = 'transparent';
            el.style.boxShadow = 'none';
        }

        this._highlightKey = key;

        // Apply new
        if (key && this._entryElements[key]) {
            const el = this._entryElements[key];
            el.style.background = 'rgba(128, 203, 196, 0.08)';
            el.style.borderLeftColor = '#80cbc4';
            el.style.boxShadow = 'inset 0 0 12px rgba(128, 203, 196, 0.06)';
            // Scroll into view if needed
            el.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
        }
    }

    // ========================================================================
    // Public API
    // ========================================================================

    show() {
        this.panel.style.display = 'flex';
        this.visible = true;
    }

    hide() {
        this.panel.style.display = 'none';
        this.visible = false;
    }

    toggle() {
        if (this.visible) this.hide();
        else this.show();
    }
}
