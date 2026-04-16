/**
 * Shared tooltip positioning and DOM management.
 * Each dataset type retains its own raycasting and data formatting;
 * this class consolidates the identical DOM show/hide/position logic.
 */
export class TooltipManager {
    /**
     * @param {string} elementId - ID of the tooltip DOM element
     */
    constructor(elementId) {
        this.el = document.getElementById(elementId);
    }

    /**
     * Show tooltip with HTML content near the mouse cursor.
     * @param {string} html - innerHTML to display
     * @param {number} cx - clientX
     * @param {number} cy - clientY
     * @param {number} [offset=15] - pixel offset from cursor
     */
    show(html, cx, cy, offset = 15) {
        this.el.innerHTML = html;
        this.el.style.display = 'block';
        this.position(cx, cy, offset);
    }

    /** Reposition an already-visible tooltip near the cursor. */
    position(cx, cy, offset = 15) {
        let x = cx + offset;
        let y = cy + offset;
        const w = this.el.offsetWidth;
        const h = this.el.offsetHeight;
        if (x + w > window.innerWidth) x = cx - w - offset;
        if (y + h > window.innerHeight) y = cy - h - offset;
        this.el.style.left = x + 'px';
        this.el.style.top = y + 'px';
    }

    /** Hide the tooltip. */
    hide() {
        this.el.style.display = 'none';
    }
}
