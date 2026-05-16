/**
 * LegendPanel.js — Geo-tectonic map legend with real-time hover highlight.
 *
 * Displays all active geo-tectonic symbol types with canvas-drawn previews,
 * labels, and descriptions. When the user hovers a feature in the 3D viewport,
 * the corresponding legend entry highlights in real-time (synchronized with
 * the tooltip bubble via EventBus).
 *
 * Dockable panel: Windows > "Legend" (shortcut 7 or Ctrl+Shift+7).
 *
 * @license MIT
 */

import { createLogger } from '../../utils/Logger.js';
import { eventBus } from '../../utils/EventBus.js';

const log = createLogger('LegendPanel');

// ============================================================================
// Legend entry definitions — matches GeoTectonicRenderer STYLE_CATALOG
// ============================================================================

const LEGEND_CATEGORIES = [
    {
        title: 'Tectonic Faults',
        entries: [
            {
                key: 'thrust_active',
                symbol: 'tooth',
                color: '#111111',
                weight: 2.0,
                label: 'Thrust Fault (Active)',
                desc: 'Convergent boundary — filled sawteeth on overriding plate',
            },
            {
                key: 'thrust_tertiary',
                symbol: 'tooth',
                color: '#333333',
                weight: 1.5,
                label: 'Thrust Fault (Tertiary)',
                desc: 'Older convergent boundary',
            },
            {
                key: 'thrust_subsurface',
                symbol: 'tooth',
                color: '#555555',
                weight: 1.0,
                label: 'Thrust Fault (Sub-surface)',
                desc: 'Buried convergent boundary',
            },
            {
                key: 'normal_active',
                symbol: 'tick',
                color: '#111111',
                weight: 1.5,
                label: 'Normal Fault (Active)',
                desc: 'Extensional — ticks on downthrown side',
            },
            {
                key: 'normal_tertiary',
                symbol: 'tick',
                color: '#333333',
                weight: 1.0,
                label: 'Normal Fault (Tertiary)',
                desc: 'Older extensional fault',
            },
            {
                key: 'normal_subsurface',
                symbol: 'tick',
                color: '#555555',
                weight: 0.8,
                label: 'Normal Fault (Sub-surface)',
                desc: 'Buried extensional fault',
            },
            {
                key: 'strikeslip_active',
                symbol: 'half_arrow',
                color: '#111111',
                weight: 1.5,
                label: 'Strike-Slip Fault (Active)',
                desc: 'Transform — half-arrows show lateral sense',
            },
            {
                key: 'strikeslip_tertiary',
                symbol: 'half_arrow',
                color: '#333333',
                weight: 1.0,
                label: 'Strike-Slip Fault (Tertiary)',
                desc: 'Older transform fault',
            },
            {
                key: 'strikeslip_subsurface',
                symbol: 'half_arrow',
                color: '#555555',
                weight: 0.8,
                label: 'Strike-Slip Fault (Sub-surface)',
                desc: 'Buried transform fault',
            },
            {
                key: 'reverse_active',
                symbol: 'tooth',
                color: '#111111',
                weight: 1.5,
                label: 'Reverse Fault (Active)',
                desc: 'Compressional — teeth on upper plate',
            },
        ],
    },
    {
        title: 'Folds',
        entries: [
            {
                key: 'anticline_active',
                symbol: 'chevron_out',
                color: '#dd2266',
                weight: 1.5,
                label: 'Anticline (Active)',
                desc: 'Convex-up fold — arrows diverge from axis',
            },
            {
                key: 'anticline_tertiary',
                symbol: 'chevron_out',
                color: '#aa4466',
                weight: 1.0,
                label: 'Anticline (Tertiary)',
                desc: 'Older convex-up fold',
            },
            {
                key: 'anticline_subsurface',
                symbol: 'chevron_out',
                color: '#885577',
                weight: 0.8,
                label: 'Anticline (Sub-surface)',
                desc: 'Buried convex-up fold',
            },
            {
                key: 'syncline_active',
                symbol: 'chevron_in',
                color: '#2266dd',
                weight: 1.5,
                label: 'Syncline (Active)',
                desc: 'Concave-up fold — arrows converge to axis',
            },
            {
                key: 'syncline_tertiary',
                symbol: 'chevron_in',
                color: '#4466aa',
                weight: 1.0,
                label: 'Syncline (Tertiary)',
                desc: 'Older concave-up fold',
            },
            {
                key: 'syncline_subsurface',
                symbol: 'chevron_in',
                color: '#557788',
                weight: 0.8,
                label: 'Syncline (Sub-surface)',
                desc: 'Buried concave-up fold',
            },
        ],
    },
    {
        title: 'Geological Domains',
        entries: [
            {
                key: 'accretion',
                symbol: 'spread',
                color: '#dd2222',
                weight: 2.0,
                label: 'Accretion / Spreading Axis',
                desc: 'Mid-ocean ridge — double outward arrows',
            },
            {
                key: 'oceanic_crust',
                symbol: 'fill',
                color: '#335588',
                weight: 1.0,
                label: 'Oceanic Crust',
                desc: 'Tethyan remnant oceanic lithosphere',
            },
            {
                key: 'thinned_crust',
                symbol: 'fill',
                color: '#887755',
                weight: 1.0,
                label: 'Thinned Continental Crust',
                desc: 'Rifted and attenuated continental margin',
            },
            {
                key: 'messinian_salt',
                symbol: 'fill',
                color: '#bbaa33',
                weight: 1.0,
                label: 'Messinian Salt',
                desc: 'Evaporite deposits from the Messinian Salinity Crisis (~5.96 Ma)',
            },
        ],
    },
    {
        title: 'Volcanism & Fluids',
        entries: [
            {
                key: 'volcano_backarc',
                symbol: 'triangle',
                color: '#ee2222',
                label: 'Back-Arc Volcanoes',
                desc: 'Volcanic centers above subduction zones',
            },
            {
                key: 'volcano_extension',
                symbol: 'triangle',
                color: '#ff5500',
                label: 'Extension Volcanoes',
                desc: 'Volcanic centers in rifting environments',
            },
            {
                key: 'mud_volcanoes',
                symbol: 'circle',
                color: '#cc33cc',
                label: 'Mud Volcanoes',
                desc: 'Submarine mud extrusion structures',
            },
            {
                key: 'salt_diapirs',
                symbol: 'circle',
                color: '#ddaa33',
                label: 'Salt Diapirs',
                desc: 'Buoyant salt intrusions piercing overlying sediment',
            },
            {
                key: 'fluid_seeps',
                symbol: 'circle',
                color: '#33aadd',
                label: 'Fluid Seeps',
                desc: 'Cold seep sites — methane, brine, or hydrocarbons',
            },
            {
                key: 'brines',
                symbol: 'fill',
                color: '#009999',
                label: 'Brine Pools',
                desc: 'Deep hypersaline anoxic basins',
            },
        ],
    },
    {
        title: 'Geohazards',
        entries: [
            {
                key: 'landslide_deposit',
                symbol: 'fill',
                color: '#886622',
                label: 'Landslide Deposits',
                desc: 'Submarine mass-transport deposits',
            },
            {
                key: 'landslide_scarp',
                symbol: 'line',
                color: '#885522',
                weight: 1.5,
                label: 'Landslide Scarps',
                desc: 'Head scarps of submarine mass failures',
            },
        ],
    },
    {
        title: 'Seismicity',
        entries: [
            {
                key: 'eq_shallow',
                symbol: 'depth_circle',
                color: '#ff3333',
                label: 'Shallow (0-33 km)',
                desc: 'Crustal earthquakes — highest hazard',
            },
            {
                key: 'eq_mid',
                symbol: 'depth_circle',
                color: '#66dd44',
                label: 'Intermediate (33-150 km)',
                desc: 'Upper mantle earthquakes',
            },
            {
                key: 'eq_deep',
                symbol: 'depth_circle',
                color: '#3366ff',
                label: 'Deep (150-700 km)',
                desc: 'Subduction zone slab earthquakes',
            },
        ],
    },
    {
        title: 'Survey & Reference',
        entries: [
            {
                key: 'canyons',
                symbol: 'line',
                color: '#4488aa',
                weight: 1.0,
                label: 'Canyons & Channels',
                desc: 'Submarine canyon and channel systems',
            },
            {
                key: 'drill_dsdp',
                symbol: 'circle',
                color: '#9999bb',
                label: 'DSDP Sites',
                desc: 'Deep Sea Drilling Project boreholes (1968-1983)',
            },
            {
                key: 'drill_odp',
                symbol: 'circle',
                color: '#99bb99',
                label: 'ODP Sites',
                desc: 'Ocean Drilling Program boreholes (1985-2003)',
            },
        ],
    },
];

// Map layer style labels → legend entry keys for hover matching
const LABEL_TO_KEY = {};
function _buildLabelIndex() {
    const map = {
        'Thrust Faults (Active)': 'thrust_active',
        'Thrust Faults (Tertiary)': 'thrust_tertiary',
        'Thrust Faults (Sub-surface)': 'thrust_subsurface',
        'Normal Faults (Active)': 'normal_active',
        'Normal Faults (Tertiary)': 'normal_tertiary',
        'Normal Faults (Sub-surface)': 'normal_subsurface',
        'Strike-Slip Faults (Active)': 'strikeslip_active',
        'Strike-Slip Faults (Tertiary)': 'strikeslip_tertiary',
        'Strike-Slip Faults (Sub-surface)': 'strikeslip_subsurface',
        'Reverse Faults (Active)': 'reverse_active',
        'Reverse Faults (Tertiary)': 'reverse_tertiary',
        'Reverse Faults (Sub-surface)': 'reverse_active',
        'Anticlines (Active)': 'anticline_active',
        'Anticlines (Tertiary)': 'anticline_tertiary',
        'Anticlines (Sub-surface)': 'anticline_subsurface',
        'Synclines (Active)': 'syncline_active',
        'Synclines (Tertiary)': 'syncline_tertiary',
        'Synclines (Sub-surface)': 'syncline_subsurface',
        'Accretion Axes': 'accretion',
        'Oceanic Crust': 'oceanic_crust',
        'Thinned Continental Crust': 'thinned_crust',
        'Messinian Salt': 'messinian_salt',
        'Back-Arc Volcanoes': 'volcano_backarc',
        'Extension Volcanoes': 'volcano_extension',
        'Mud Volcanoes': 'mud_volcanoes',
        'Salt Diapirs': 'salt_diapirs',
        'Fluid Seeps': 'fluid_seeps',
        'Brine Pools': 'brines',
        'Landslide Deposits': 'landslide_deposit',
        'Landslide Scarps': 'landslide_scarp',
        'Earthquakes M4-M8': 'eq_shallow',
        'Earthquakes M5-M9': 'eq_shallow',
        'Canyons & Channels': 'canyons',
        'DSDP Sites': 'drill_dsdp',
        'ODP Sites': 'drill_odp',
    };
    Object.assign(LABEL_TO_KEY, map);
}
_buildLabelIndex();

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

function _drawSymbol(ctx, symbol, color, weight, x, y, w, h) {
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
        case 'half_arrow': {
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
        case 'chevron_out': {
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
        case 'chevron_in': {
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
        case 'depth_circle': {
            // Circle with depth-color ring
            ctx.beginPath();
            ctx.arc(cx, cy, 5, 0, Math.PI * 2);
            ctx.fill();
            ctx.strokeStyle = '#ffffff44';
            ctx.lineWidth = 1;
            ctx.stroke();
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
        this._entryElements = {}; // key → DOM element

        this._createPanel();
        this._buildLegend();
        this._bindEvents();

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
        closeBtn.textContent = '\u00d7';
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

        // Attribution footer
        const footer = document.createElement('div');
        footer.style.cssText = `
            padding: 6px 14px;
            border-top: 1px solid #2a2a44;
            color: #556;
            font-size: 10px;
            font-style: italic;
            text-align: center;
        `;
        footer.textContent = 'Mascle & Mascle, CCGM 2012 \u2014 FGDC/USGS symbology';
        this.panel.appendChild(footer);

        this.container.appendChild(this.panel);
    }

    _buildLegend() {
        this._body.innerHTML = '';
        this._entryElements = {};

        for (const cat of LEGEND_CATEGORIES) {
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

            // Entries
            for (const entry of cat.entries) {
                const row = document.createElement('div');
                row.style.cssText = `
                    display: flex; align-items: center; gap: 8px;
                    padding: 4px 14px;
                    transition: background 0.2s, box-shadow 0.2s;
                    border-left: 3px solid transparent;
                    cursor: default;
                `;
                row.dataset.legendKey = entry.key;

                // Symbol canvas
                const canvas = document.createElement('canvas');
                canvas.width = 44;
                canvas.height = 18;
                canvas.style.cssText = 'flex-shrink:0; image-rendering:auto;';
                const ctx = canvas.getContext('2d');
                _drawSymbol(ctx, entry.symbol, entry.color, entry.weight, 0, 0, 44, 18);
                row.appendChild(canvas);

                // Label + description
                const textDiv = document.createElement('div');
                textDiv.style.cssText = 'flex:1; min-width:0;';
                const labelEl = document.createElement('div');
                labelEl.style.cssText = `color:#ddd; font-size:12px; white-space:nowrap; overflow:hidden; text-overflow:ellipsis;`;
                labelEl.textContent = entry.label;
                textDiv.appendChild(labelEl);
                if (entry.desc) {
                    const descEl = document.createElement('div');
                    descEl.style.cssText = 'color:#667; font-size:10px; line-height:1.3; margin-top:1px;';
                    descEl.textContent = entry.desc;
                    textDiv.appendChild(descEl);
                }
                row.appendChild(textDiv);

                this._body.appendChild(row);
                this._entryElements[entry.key] = row;
            }
        }
    }

    _bindEvents() {
        // Listen for geo-tectonic hover events from tooltip provider
        eventBus.on('geotectonic:hover', ({ layerLabel }) => {
            const key = LABEL_TO_KEY[layerLabel] || null;
            this._setHighlight(key);
        });
        eventBus.on('geotectonic:hover:clear', () => {
            this._setHighlight(null);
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
