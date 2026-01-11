/**
 * Lasso Command - Undo/Redo for lasso tool state changes
 *
 * Uses state snapshots to capture the entire lasso state before and after
 * an action, allowing complete restoration on undo/redo.
 *
 * @license MIT
 */

import { Command } from '../Command.js';

export class LassoCommand extends Command {
    /**
     * @param {string} name - Display name (e.g., "Add vertex", "Move vertex")
     * @param {LassoTool} lassoTool - Reference to the lasso tool
     * @param {Object} beforeState - State snapshot before the action
     * @param {Object} afterState - State snapshot after the action
     */
    constructor(name, lassoTool, beforeState, afterState) {
        super(name);
        this.lassoTool = lassoTool;
        this.beforeState = beforeState;
        this.afterState = afterState;
    }

    execute() {
        this.lassoTool.restoreState(this.afterState);
    }

    undo() {
        this.lassoTool.restoreState(this.beforeState);
    }

    serialize() {
        return {
            ...super.serialize(),
            type: 'lasso',
            beforeVertexCount: this.beforeState.vertices?.length || 0,
            afterVertexCount: this.afterState.vertices?.length || 0
        };
    }
}
