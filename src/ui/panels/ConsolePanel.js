/**
 * Console window: what the page has logged (console.log, info, warn, error,
 * uncaught errors and rejected promises), collected from the page's very start
 * by the script at the top of prism-app.html (window.prismConsole). A window
 * like the others: it drags, docks, resizes, minimizes, maximizes and closes.
 * The status bar's Console button and Windows > Console open it.
 *
 * @license MIT
 */

/** A line's colour, by its level */
const LEVEL_COLORS = { log: '#aaa', info: '#4fc3f7', warn: '#ff0', error: '#f44' };

/** How near the last line (px) still counts as being at the end */
const AT_END = 4;

export class ConsolePanel {
    /**
     * @param {HTMLElement} container - Where the window goes
     * @param {{lines: {level: string, text: string}[], maxLines: number, onLine: ?Function}} capture -
     *   The page's lines so far (window.prismConsole); onLine is set to hear each new one
     */
    constructor(container, capture) {
        this.capture = capture;
        this.visible = false;
        // The view follows new lines while it is at the end; scrolled up to read, it stays
        this._followEnd = true;

        // Dockable panel interface (panelElement and headerElement made below)
        this.panelId = 'console-panel';
        this.dockWidth = 420;
        this.dockHeight = 260;
        this.minWidth = 260;
        this.minHeight = 120;

        this._createPanel(container);
        this._addStatusBarButton();
        capture.onLine = (line) => this._addLine(line);
    }

    /** @private */
    _createPanel(container) {
        const panel = document.createElement('div');
        panel.id = this.panelId;
        panel.className = 'console-panel';
        panel.style.cssText = `
            position: fixed;
            left: 300px;
            top: ${Math.max(60, window.innerHeight - 350)}px;
            width: 720px;
            height: 300px;
            background: rgba(20, 20, 35, 0.95);
            border: 1px solid #333355;
            border-radius: 4px;
            display: none;
            flex-direction: column;
            z-index: 1001;
            box-shadow: 0 4px 16px rgba(0, 0, 0, 0.4);
            backdrop-filter: blur(10px);
            overflow: hidden;
        `;

        const header = document.createElement('div');
        header.style.cssText = `
            display: flex;
            justify-content: space-between;
            align-items: center;
            padding: 10px 12px;
            background: rgba(30, 30, 50, 0.9);
            border-bottom: 1px solid #333355;
            font-size: 16px;
        `;
        const title = document.createElement('span');
        title.style.cssText = 'color: #4fc3f7; letter-spacing: 1px;';
        title.textContent = 'Console';
        header.appendChild(title);
        panel.appendChild(header);

        const lines = document.createElement('div');
        lines.className = 'console-panel-lines';
        lines.style.cssText = `
            flex: 1;
            min-height: 0;
            overflow-y: auto;
            padding: 6px 10px;
            font-size: 12px;
            line-height: 1.4;
            user-select: text;
        `;
        lines.addEventListener('scroll', () => {
            this._followEnd = lines.scrollHeight - lines.scrollTop - lines.clientHeight <= AT_END;
        });
        // Resized, docked, restored from its tab: still at the end
        new ResizeObserver(() => this._followEnd && this._toEnd()).observe(lines);
        panel.appendChild(lines);

        this.panelElement = panel;
        this.headerElement = header;
        this.linesElement = lines;
        container.appendChild(panel);
    }

    /**
     * The status bar's button: opens and closes the window.
     * @private
     */
    _addStatusBarButton() {
        const button = document.createElement('div');
        button.textContent = 'Console';
        // On the right (app.css: just after the Position, Kaveh 2026-11-27)
        button.className = 'status-console';
        button.style.cssText =
            'background: #4fc3f7; color: #000; padding: 2px 10px; border-radius: 3px; ' +
            'font: bold 11px Play, sans-serif; cursor: pointer; line-height: 18px;';
        button.addEventListener('click', () => this.toggle());
        document.getElementById('status-bar')?.appendChild(button);
    }

    /** @private */
    _lineElement({ level, text }) {
        const line = document.createElement('div');
        line.style.cssText =
            `color: ${LEVEL_COLORS[level] ?? LEVEL_COLORS.log}; border-bottom: 1px solid #222; padding: 2px 0; ` +
            'white-space: pre-wrap; overflow-wrap: anywhere;';
        line.textContent = `[${level.toUpperCase()}] ${text}`;
        return line;
    }

    /** @private */
    _toEnd() {
        this.linesElement.scrollTop = this.linesElement.scrollHeight;
    }

    /**
     * A new line, shown at once while the window is open (closed, the next opening reads them all).
     * @private
     */
    _addLine(line) {
        if (!this.visible) return;
        const lines = this.linesElement;
        lines.appendChild(this._lineElement(line));
        if (lines.childElementCount > this.capture.maxLines) lines.firstElementChild.remove();
        if (this._followEnd) this._toEnd();
    }

    show() {
        this.visible = true;
        this.panelElement.style.display = 'flex';
        this.linesElement.replaceChildren(...this.capture.lines.map((line) => this._lineElement(line)));
        this._followEnd = true;
        this._toEnd();
    }

    hide() {
        this.visible = false;
        this.panelElement.style.display = 'none';
    }

    toggle() {
        if (this.visible) this.hide();
        else this.show();
    }
}
