/**
 * ContextMenu.js — Reusable right-click context menu.
 *
 * Singleton DOM element positioned at mouse coordinates, styled to match
 * PRISM's dark theme. Closes on click-outside, Escape, or scroll.
 *
 * Usage:
 *   const menu = new ContextMenu();
 *   menu.show(e.pageX, e.pageY, [
 *       { label: 'Convert to static', icon: '\u{1F4BE}', action: () => { ... } },
 *       { separator: true },
 *       { label: 'Rename', action: () => { ... }, enabled: false },
 *   ]);
 *
 * @license MIT
 */

export class ContextMenu {
    constructor() {
        this._el = document.createElement('div');
        this._el.className = 'prism-context-menu';
        this._el.style.display = 'none';
        document.body.appendChild(this._el);

        this._onClickOutside = (e) => {
            if (!this._el.contains(e.target)) this.hide();
        };
        this._onKeyDown = (e) => {
            if (e.key === 'Escape') this.hide();
        };
        this._onScroll = () => this.hide();

        this._injectStyles();
    }

    /**
     * Show context menu at screen position.
     * @param {number} x — pageX
     * @param {number} y — pageY
     * @param {Array<Object>} items — menu items
     *   { label, icon?, action, enabled?, visible? } or { separator: true }
     */
    show(x, y, items) {
        this._el.innerHTML = '';

        const visible = items.filter((i) => i.visible !== false);
        if (!visible.length) return;

        for (const item of visible) {
            if (item.separator) {
                const sep = document.createElement('div');
                sep.className = 'prism-ctx-separator';
                this._el.appendChild(sep);
                continue;
            }

            const row = document.createElement('div');
            row.className = 'prism-ctx-item';
            if (item.enabled === false) row.classList.add('disabled');

            if (item.icon) {
                const ic = document.createElement('span');
                ic.className = 'prism-ctx-icon';
                ic.textContent = item.icon;
                row.appendChild(ic);
            }

            const lbl = document.createElement('span');
            lbl.className = 'prism-ctx-label';
            lbl.textContent = item.label;
            row.appendChild(lbl);

            if (item.enabled !== false) {
                row.addEventListener('click', (e) => {
                    e.stopPropagation();
                    this.hide();
                    item.action();
                });
            }

            this._el.appendChild(row);
        }

        this._el.style.display = 'block';

        // Position: measure, then clamp to viewport
        const rect = this._el.getBoundingClientRect();
        const maxX = window.innerWidth - rect.width - 4;
        const maxY = window.innerHeight - rect.height - 4;
        this._el.style.left = Math.max(0, Math.min(x, maxX)) + 'px';
        this._el.style.top = Math.max(0, Math.min(y, maxY)) + 'px';

        // Defer listeners so the triggering click doesn't immediately close
        setTimeout(() => {
            document.addEventListener('click', this._onClickOutside, true);
            document.addEventListener('contextmenu', this._onClickOutside, true);
            document.addEventListener('keydown', this._onKeyDown);
            window.addEventListener('scroll', this._onScroll, true);
        }, 0);
    }

    hide() {
        this._el.style.display = 'none';
        document.removeEventListener('click', this._onClickOutside, true);
        document.removeEventListener('contextmenu', this._onClickOutside, true);
        document.removeEventListener('keydown', this._onKeyDown);
        window.removeEventListener('scroll', this._onScroll, true);
    }

    get isVisible() {
        return this._el.style.display !== 'none';
    }

    destroy() {
        this.hide();
        this._el.remove();
    }

    _injectStyles() {
        if (document.getElementById('prism-context-menu-styles')) return;
        const style = document.createElement('style');
        style.id = 'prism-context-menu-styles';
        style.textContent = `
            .prism-context-menu {
                position: fixed;
                z-index: 100000;
                min-width: 180px;
                background: rgba(25, 25, 40, 0.97);
                border: 1px solid #444466;
                border-radius: 4px;
                box-shadow: 0 4px 16px rgba(0,0,0,0.5);
                padding: 4px 0;
                font-family: 'Segoe UI', Tahoma, sans-serif;
                font-size: 13px;
                color: #ccc;
                user-select: none;
            }
            .prism-ctx-item {
                display: flex;
                align-items: center;
                padding: 6px 14px;
                cursor: pointer;
                white-space: nowrap;
            }
            .prism-ctx-item:hover:not(.disabled) {
                background: rgba(80, 120, 200, 0.3);
                color: #fff;
            }
            .prism-ctx-item.disabled {
                color: #666;
                cursor: default;
            }
            .prism-ctx-icon {
                width: 22px;
                text-align: center;
                margin-right: 6px;
                font-size: 14px;
            }
            .prism-ctx-label {
                flex: 1;
            }
            .prism-ctx-separator {
                height: 1px;
                background: #444466;
                margin: 4px 8px;
            }
        `;
        document.head.appendChild(style);
    }
}
