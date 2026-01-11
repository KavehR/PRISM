/**
 * Toggle Command - Undo/Redo for checkbox/toggle changes
 *
 * @license MIT
 */

import { Command } from '../Command.js';

export class ToggleCommand extends Command {
    /**
     * @param {string} name - Display name (e.g., "Trilinear: ON")
     * @param {boolean} oldValue - Previous state
     * @param {boolean} newValue - New state
     * @param {Function} applyFn - Function to apply state: (value) => void
     */
    constructor(name, oldValue, newValue, applyFn) {
        super(name);
        this.oldValue = oldValue;
        this.newValue = newValue;
        this.applyFn = applyFn;
    }

    execute() {
        this.applyFn(this.newValue);
    }

    undo() {
        this.applyFn(this.oldValue);
    }

    serialize() {
        return {
            ...super.serialize(),
            type: 'toggle',
            oldValue: this.oldValue,
            newValue: this.newValue
        };
    }
}
