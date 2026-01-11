/**
 * Slider Command - Undo/Redo for slider value changes
 *
 * @license MIT
 */

import { Command } from '../Command.js';

export class SliderCommand extends Command {
    /**
     * @param {string} name - Display name (e.g., "Threshold: 0.3 -> 0.5")
     * @param {number} oldValue - Previous value
     * @param {number} newValue - New value
     * @param {Function} applyFn - Function to apply value: (value) => void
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
            type: 'slider',
            oldValue: this.oldValue,
            newValue: this.newValue
        };
    }
}
