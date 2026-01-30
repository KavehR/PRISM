/**
 * ComparisonCommand - Undo/Redo for curtain comparison position changes
 *
 * @license MIT
 */

import { Command } from '../Command.js';

export class ComparisonCommand extends Command {
    /**
     * @param {string} datasetId - Dataset ID
     * @param {number} oldValue - Previous clip value (0-1)
     * @param {number} newValue - New clip value (0-1)
     * @param {Function} applyFn - Function to apply value: (datasetId, value) => void
     */
    constructor(datasetId, oldValue, newValue, applyFn) {
        const displayOld = (oldValue * 100).toFixed(0);
        const displayNew = (newValue * 100).toFixed(0);
        super(`Curtain: ${displayOld}% → ${displayNew}%`);

        this.datasetId = datasetId;
        this.oldValue = oldValue;
        this.newValue = newValue;
        this.applyFn = applyFn;
    }

    execute() {
        this.applyFn(this.datasetId, this.newValue);
    }

    undo() {
        this.applyFn(this.datasetId, this.oldValue);
    }

    serialize() {
        return {
            ...super.serialize(),
            type: 'comparison',
            datasetId: this.datasetId,
            oldValue: this.oldValue,
            newValue: this.newValue
        };
    }
}
