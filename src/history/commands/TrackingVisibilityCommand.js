/**
 * TrackingVisibilityCommand - Undo/Redo for individual tracking visibility changes
 *
 * @license MIT
 */

import { Command } from '../Command.js';

export class TrackingVisibilityCommand extends Command {
    /**
     * @param {string} individualKey - Individual key (e.g., "Croatia_device123")
     * @param {string} displayName - Display name for the individual
     * @param {boolean} oldVisible - Previous visibility state
     * @param {boolean} newVisible - New visibility state
     * @param {Function} applyFn - Function to apply visibility: (individualKey, visible) => void
     */
    constructor(individualKey, displayName, oldVisible, newVisible, applyFn) {
        const action = newVisible ? 'Show' : 'Hide';
        super(`${action} ${displayName}`);

        this.individualKey = individualKey;
        this.displayName = displayName;
        this.oldVisible = oldVisible;
        this.newVisible = newVisible;
        this.applyFn = applyFn;
    }

    execute() {
        this.applyFn(this.individualKey, this.newVisible);
    }

    undo() {
        this.applyFn(this.individualKey, this.oldVisible);
    }

    serialize() {
        return {
            ...super.serialize(),
            type: 'trackingVisibility',
            individualKey: this.individualKey,
            displayName: this.displayName,
            oldVisible: this.oldVisible,
            newVisible: this.newVisible
        };
    }
}

/**
 * TrackingGroupVisibilityCommand - Undo/Redo for country/group visibility changes
 */
export class TrackingGroupVisibilityCommand extends Command {
    /**
     * @param {string} groupKey - Group key (e.g., "Croatia")
     * @param {string[]} individualKeys - Array of individual keys in the group
     * @param {Object} oldVisibilities - Previous visibility states { key: boolean }
     * @param {boolean} newVisible - New visibility state for all
     * @param {Function} applyFn - Function to apply visibility: (individualKey, visible) => void
     */
    constructor(groupKey, individualKeys, oldVisibilities, newVisible, applyFn) {
        const action = newVisible ? 'Show' : 'Hide';
        super(`${action} ${groupKey} (${individualKeys.length})`);

        this.groupKey = groupKey;
        this.individualKeys = individualKeys;
        this.oldVisibilities = oldVisibilities;
        this.newVisible = newVisible;
        this.applyFn = applyFn;
    }

    execute() {
        for (const key of this.individualKeys) {
            this.applyFn(key, this.newVisible);
        }
    }

    undo() {
        for (const key of this.individualKeys) {
            this.applyFn(key, this.oldVisibilities[key]);
        }
    }

    serialize() {
        return {
            ...super.serialize(),
            type: 'trackingGroupVisibility',
            groupKey: this.groupKey,
            individualKeys: this.individualKeys,
            oldVisibilities: this.oldVisibilities,
            newVisible: this.newVisible
        };
    }
}
