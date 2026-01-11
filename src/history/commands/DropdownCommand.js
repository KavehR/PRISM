/**
 * Dropdown Command - Undo/Redo for dropdown/select changes
 *
 * @license MIT
 */

import { Command } from '../Command.js';

export class DropdownCommand extends Command {
    /**
     * @param {string} name - Display name (e.g., "Camera: top -> persp")
     * @param {string} oldValue - Previous selection
     * @param {string} newValue - New selection
     * @param {Function} applyFn - Function to apply selection: (value) => void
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
            type: 'dropdown',
            oldValue: this.oldValue,
            newValue: this.newValue
        };
    }
}
