/**
 * TimelineProgressCommand - Undo/Redo for timeline animation position changes
 *
 * @license MIT
 */

import { Command } from '../Command.js';

export class TimelineProgressCommand extends Command {
    /**
     * @param {number} oldProgress - Previous progress (0-1)
     * @param {number} newProgress - New progress (0-1)
     * @param {Function} applyFn - Function to apply progress: (progress) => void
     * @param {Object} [timeRange] - Optional time range for display formatting
     */
    constructor(oldProgress, newProgress, applyFn, timeRange = null) {
        let name;

        if (timeRange && timeRange.min && timeRange.max) {
            // Format as dates
            const oldTime = new Date(timeRange.min + oldProgress * (timeRange.max - timeRange.min));
            const newTime = new Date(timeRange.min + newProgress * (timeRange.max - timeRange.min));
            const oldStr = oldTime.toLocaleDateString();
            const newStr = newTime.toLocaleDateString();
            name = `Timeline: ${oldStr} → ${newStr}`;
        } else {
            // Format as percentages
            const displayOld = (oldProgress * 100).toFixed(0);
            const displayNew = (newProgress * 100).toFixed(0);
            name = `Timeline: ${displayOld}% → ${displayNew}%`;
        }

        super(name);

        this.oldProgress = oldProgress;
        this.newProgress = newProgress;
        this.applyFn = applyFn;
        this.timeRange = timeRange;
    }

    execute() {
        this.applyFn(this.newProgress);
    }

    undo() {
        this.applyFn(this.oldProgress);
    }

    serialize() {
        return {
            ...super.serialize(),
            type: 'timelineProgress',
            oldProgress: this.oldProgress,
            newProgress: this.newProgress,
            timeRange: this.timeRange
        };
    }
}
