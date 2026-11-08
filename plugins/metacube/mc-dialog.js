/**
 * McDialog — Vanilla draggable/resizable dialog.
 * Replaces jQuery UI .dialog() for Metacube.
 * Keeps ui-dialog CSS class names for visual compatibility with jQuery UI theme.
 */
export class McDialog {
    constructor(contentEl, opts = {}) {
        this._contentEl = contentEl;
        this._width  = opts.width  ?? 400;
        this._height = opts.height ?? 300;
        this._isOpen = false;
        this._data   = new Map();
        this._cb = {
            open:       opts.open       ?? null,
            close:      opts.close      ?? null,
            dragStart:  opts.dragStart  ?? null,
            drag:       opts.drag       ?? null,
            dragStop:   opts.dragStop   ?? null,
            resizeStop: opts.resizeStop ?? null,
        };
        this._build();
        if (opts.autoOpen !== false) this.open();
    }

    /* ---- public accessors ---- */
    get widget()      { return this._wrapper; }
    get titlebar()    { return this._titlebar; }
    get contentArea() { return this._contentWrap; }

    /* ---- open / close ---- */
    open() {
        this._wrapper.style.display = '';
        this._isOpen = true;
        // Overlaps PRISM's floating windows and comes forward when pressed, as they do
        const dock = window.APP?.dockManager;
        if (dock) {
            dock.addFreeWindow(this._wrapper, this._titlebar);
            dock.raiseFreeWindow(this._wrapper);
        }
        this._cb.open?.();
    }
    close() {
        this._wrapper.style.display = 'none';
        this._isOpen = false;
        this._cb.close?.();
    }
    isOpen() { return this._isOpen; }

    /* ---- size ---- */
    getWidth()    { return this._width; }
    setWidth(w)   { this._width = w;  this._wrapper.style.width  = w + 'px'; }
    getHeight()   { return this._height; }
    setHeight(h)  { this._height = h; this._wrapper.style.height = h + 'px'; }

    /* ---- position ---- */
    setPosition(left, top) {
        this._wrapper.style.left = left + 'px';
        this._wrapper.style.top  = top  + 'px';
    }
    getOffset() {
        const r = this._wrapper.getBoundingClientRect();
        return { left: r.left + window.scrollX, top: r.top + window.scrollY };
    }
    getPosition() {
        return { left: this._wrapper.offsetLeft, top: this._wrapper.offsetTop };
    }

    /* ---- wrapper dimensions ---- */
    outerWidth()  { return this._wrapper.offsetWidth; }
    outerHeight() { return this._wrapper.offsetHeight; }

    /* ---- arbitrary data store ---- */
    data(key, val) {
        if (val === undefined) return this._data.get(key);
        this._data.set(key, val);
    }

    /* ================================================================
       PRIVATE — build wrapper
       ================================================================ */
    _build() {
        const w = this._wrapper = document.createElement('div');
        w.className = 'ui-dialog ui-corner-all ui-widget ui-widget-content ui-front ui-draggable ui-resizable';
        const menuH = document.querySelector('.prism-menubar')?.offsetHeight || 28;
        const defLeft = Math.max(0, (window.innerWidth - this._width) / 2);
        const defTop = menuH + 10;
        w.style.cssText = `position:absolute; width:${this._width}px; height:${this._height}px; left:${defLeft}px; top:${defTop}px; display:none; z-index:9500;`;

        // Titlebar
        const tb = this._titlebar = document.createElement('div');
        tb.className = 'ui-dialog-titlebar ui-corner-all ui-widget-header ui-helper-clearfix ui-draggable-handle';
        const ts = document.createElement('span');
        ts.className = 'ui-dialog-title';
        ts.textContent = this._contentEl.getAttribute('title') || '';
        tb.appendChild(ts);

        // Content wrap
        const cw = this._contentWrap = document.createElement('div');
        cw.className = 'ui-dialog-content ui-widget-content';
        cw.style.overflow = 'auto';

        // Re-parent content into wrapper
        const parent = this._contentEl.parentNode;
        parent.insertBefore(w, this._contentEl);
        cw.appendChild(this._contentEl);
        this._contentEl.style.display = '';
        w.appendChild(tb);
        w.appendChild(cw);

        this._setupDrag();
        this._setupResize();
    }

    /* ================================================================
       PRIVATE — drag via titlebar
       ================================================================ */
    _setupDrag() {
        let sx, sy, sl, st;

        const down = (e) => {
            if (e.target.closest('button, input, select, textarea')) return;
            e.preventDefault();
            sx = e.clientX; sy = e.clientY;
            const r = this._wrapper.getBoundingClientRect();
            sl = r.left; st = r.top;
            this._cb.dragStart?.(e, { position: { left: sl, top: st }, offset: { left: sl, top: st } });
            document.addEventListener('mousemove', move);
            document.addEventListener('mouseup', up);
        };

        const move = (e) => {
            const nl = sl + e.clientX - sx;
            const nt = st + e.clientY - sy;
            this._wrapper.style.left = nl + 'px';
            this._wrapper.style.top  = nt + 'px';
            this._cb.drag?.(e, { position: { left: nl, top: nt }, offset: { left: nl, top: nt } });
        };

        const up = (e) => {
            document.removeEventListener('mousemove', move);
            document.removeEventListener('mouseup', up);
            const r = this._wrapper.getBoundingClientRect();
            this._cb.dragStop?.(e, { position: { left: r.left, top: r.top }, offset: { left: r.left, top: r.top } });
        };

        this._titlebar.addEventListener('mousedown', down);
    }

    /* ================================================================
       PRIVATE — resize via edge/corner handles
       ================================================================ */
    _setupResize() {
        for (const h of ['n','e','s','w','ne','se','sw','nw']) {
            const grip = document.createElement('div');
            grip.className = `ui-resizable-handle ui-resizable-${h}`;
            grip.style.cssText = McDialog._handleCSS(h);
            this._wrapper.appendChild(grip);
            this._bindResize(grip, h);
        }
    }

    static _handleCSS(h) {
        const b = 'position:absolute;z-index:90;';
        const s = '7px';
        switch (h) {
            case 'n':  return b + `top:-3px;left:0;right:0;height:${s};cursor:n-resize;`;
            case 's':  return b + `bottom:-3px;left:0;right:0;height:${s};cursor:s-resize;`;
            case 'e':  return b + `right:-3px;top:0;bottom:0;width:${s};cursor:e-resize;`;
            case 'w':  return b + `left:-3px;top:0;bottom:0;width:${s};cursor:w-resize;`;
            case 'ne': return b + `top:-3px;right:-3px;width:${s};height:${s};cursor:ne-resize;`;
            case 'se': return b + `bottom:-3px;right:-3px;width:${s};height:${s};cursor:se-resize;`;
            case 'sw': return b + `bottom:-3px;left:-3px;width:${s};height:${s};cursor:sw-resize;`;
            case 'nw': return b + `top:-3px;left:-3px;width:${s};height:${s};cursor:nw-resize;`;
        }
    }

    _bindResize(grip, handle) {
        let sx, sy, sw, sh, sl, st;
        grip.addEventListener('mousedown', (e) => {
            e.preventDefault();
            e.stopPropagation();
            sx = e.clientX; sy = e.clientY;
            sw = this._wrapper.offsetWidth;
            sh = this._wrapper.offsetHeight;
            const r = this._wrapper.getBoundingClientRect();
            sl = r.left; st = r.top;

            const move = (e) => {
                const dx = e.clientX - sx, dy = e.clientY - sy;
                let w = sw, h = sh, l = sl, t = st;
                if (handle.includes('e')) w = sw + dx;
                if (handle.includes('w')) { w = sw - dx; l = sl + dx; }
                if (handle.includes('s')) h = sh + dy;
                if (handle.includes('n')) { h = sh - dy; t = st + dy; }
                if (w > 100) { this._wrapper.style.width = w + 'px'; this._width = w; }
                if (h > 50)  { this._wrapper.style.height = h + 'px'; this._height = h; }
                if (handle.includes('w') && w > 100) this._wrapper.style.left = l + 'px';
                if (handle.includes('n') && h > 50)  this._wrapper.style.top  = t + 'px';
            };

            const up = () => {
                document.removeEventListener('mousemove', move);
                document.removeEventListener('mouseup', up);
                this._cb.resizeStop?.();
            };
            document.addEventListener('mousemove', move);
            document.addEventListener('mouseup', up);
        });
    }
}
