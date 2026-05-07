/**
 * DatasetHistoryManager.js - Per-dataset undo/redo history
 *
 * Each dataset has its own history manager for isolated undo/redo operations.
 * Based on the HistoryManager pattern but scoped to a single dataset.
 */

import { eventBus } from '../utils/EventBus.js';
import { Command } from '../history/Command.js';
import { GroupCommand } from '../history/commands/GroupCommand.js';
import { createLogger } from '../utils/Logger.js';

const log = createLogger('DatasetHistoryManager');

/**
 * Dataset History Events
 */
export const DatasetHistoryEvents = {
    CHANGED: 'dataset:history:changed',
    UNDO: 'dataset:history:undo',
    REDO: 'dataset:history:redo',
    COMMAND_ADDED: 'dataset:history:command:added',
    COMMAND_DELETED: 'dataset:history:command:deleted',
};

/**
 * Per-dataset history manager
 */
export class DatasetHistoryManager {
    /**
     * Create a history manager for a specific dataset
     * @param {string} datasetId - The dataset ID this history belongs to
     */
    constructor(datasetId) {
        this.datasetId = datasetId;

        /**
         * All commands stored by ID
         * @type {Map<string, Command>}
         */
        this.commands = new Map();

        /**
         * Main history branch (array of command IDs)
         * @type {string[]}
         */
        this.mainBranch = [];

        /**
         * Saved branches for branching history
         * @type {Map<string, {parentId: string, commands: string[]}>}
         */
        this.branches = new Map();

        /**
         * Current position in history (-1 means no commands)
         * @type {number}
         */
        this.currentIndex = -1;

        /**
         * Prevent re-entry during undo/redo
         * @type {boolean}
         */
        this.isExecuting = false;

        /**
         * Grouping state for batching commands
         * @type {boolean}
         */
        this.groupingActive = false;

        /**
         * Commands pending in current group
         * @type {Command[]}
         */
        this.pendingGroup = [];

        /**
         * Name for current group
         * @type {string}
         */
        this.groupName = '';

        /**
         * Maximum history size
         * @type {number}
         */
        this.maxHistorySize = 100;
    }

    /**
     * Execute a command and add to history
     * @param {Command} command - The command to execute
     */
    execute(command) {
        if (this.isExecuting) return;

        // Tag command with dataset ID
        command.datasetId = this.datasetId;

        // If grouping, add to pending group
        if (this.groupingActive) {
            this.pendingGroup.push(command);
            command.execute();
            return;
        }

        // Create branch if not at end
        if (this.currentIndex < this.mainBranch.length - 1) {
            this._createBranch();
        }

        // Store and execute
        this.commands.set(command.id, command);
        this.mainBranch.push(command.id);
        this.currentIndex++;
        command.execute();

        this._trimHistory();
        this._emitChanged();

        log.debug(`Command executed: ${command.name}`, { datasetId: this.datasetId });
    }

    /**
     * Start grouping commands (e.g., for slider drag)
     * @param {string} name - Display name for the group
     */
    beginGroup(name) {
        if (this.groupingActive) {
            this.endGroup();
        }
        this.groupingActive = true;
        this.pendingGroup = [];
        this.groupName = name;
    }

    /**
     * End grouping and create a single GroupCommand
     */
    endGroup() {
        if (!this.groupingActive) return;
        this.groupingActive = false;

        if (this.pendingGroup.length > 0) {
            const group = new GroupCommand(this.groupName, this.pendingGroup);
            group.datasetId = this.datasetId;

            if (this.currentIndex < this.mainBranch.length - 1) {
                this._createBranch();
            }

            this.commands.set(group.id, group);
            this.mainBranch.push(group.id);
            this.currentIndex++;

            this._trimHistory();
            this._emitChanged();
        }

        this.pendingGroup = [];
        this.groupName = '';
    }

    /**
     * Cancel current grouping without creating a command
     */
    cancelGroup() {
        if (!this.groupingActive) return;

        // Undo all pending commands
        for (let i = this.pendingGroup.length - 1; i >= 0; i--) {
            this.pendingGroup[i].undo();
        }

        this.groupingActive = false;
        this.pendingGroup = [];
        this.groupName = '';
    }

    /**
     * Undo the last command
     * @returns {boolean} Whether undo was performed
     */
    undo() {
        if (this.currentIndex < 0 || this.isExecuting) return false;

        if (this.groupingActive) {
            this.endGroup();
        }

        this.isExecuting = true;

        const commandId = this.mainBranch[this.currentIndex];
        const command = this.commands.get(commandId);

        if (command) {
            command.undo();
            this.currentIndex--;

            eventBus.emit(DatasetHistoryEvents.UNDO, {
                datasetId: this.datasetId,
                command,
            });
            this._emitChanged();

            log.debug(`Undo: ${command.name}`, { datasetId: this.datasetId });
        }

        this.isExecuting = false;
        return true;
    }

    /**
     * Redo the next command
     * @returns {boolean} Whether redo was performed
     */
    redo() {
        if (this.currentIndex >= this.mainBranch.length - 1 || this.isExecuting) return false;

        this.isExecuting = true;

        this.currentIndex++;
        const commandId = this.mainBranch[this.currentIndex];
        const command = this.commands.get(commandId);

        if (command) {
            command.execute();

            eventBus.emit(DatasetHistoryEvents.REDO, {
                datasetId: this.datasetId,
                command,
            });
            this._emitChanged();

            log.debug(`Redo: ${command.name}`, { datasetId: this.datasetId });
        }

        this.isExecuting = false;
        return true;
    }

    /**
     * Jump to a specific point in history
     * @param {string} commandId - ID of the command to jump to
     */
    jumpTo(commandId) {
        const targetIndex = this.mainBranch.indexOf(commandId);
        if (targetIndex === -1) return;

        while (this.currentIndex > targetIndex) {
            this.undo();
        }
        while (this.currentIndex < targetIndex) {
            this.redo();
        }
    }

    /**
     * Delete a command from history
     * @param {string} commandId - ID of the command to delete
     * @returns {boolean} Whether deletion was successful
     */
    deleteCommand(commandId) {
        const index = this.mainBranch.indexOf(commandId);
        if (index === -1) return false;

        // Undo to before the command
        while (this.currentIndex >= index) {
            this.undo();
        }

        // Remove from branch and map
        this.mainBranch.splice(index, 1);
        this.commands.delete(commandId);

        eventBus.emit(DatasetHistoryEvents.COMMAND_DELETED, {
            datasetId: this.datasetId,
            commandId,
        });
        this._emitChanged();

        return true;
    }

    /**
     * Clear all history
     */
    clear() {
        while (this.currentIndex >= 0) {
            this.undo();
        }

        this.commands.clear();
        this.mainBranch = [];
        this.branches.clear();
        this.currentIndex = -1;

        this._emitChanged();
    }

    /**
     * Check if undo is available
     * @returns {boolean}
     */
    canUndo() {
        return this.currentIndex >= 0;
    }

    /**
     * Check if redo is available
     * @returns {boolean}
     */
    canRedo() {
        return this.currentIndex < this.mainBranch.length - 1;
    }

    /**
     * Get current state for UI updates
     * @returns {Object} Current history state
     */
    getState() {
        return {
            datasetId: this.datasetId,
            commands: this.mainBranch.map((id) => this.commands.get(id)).filter(Boolean),
            currentIndex: this.currentIndex,
            canUndo: this.canUndo(),
            canRedo: this.canRedo(),
            branches: Array.from(this.branches.entries()).map(([id, branch]) => ({
                id,
                parentId: branch.parentId,
                commandCount: branch.commands.length,
            })),
        };
    }

    /**
     * Serialize history for project save.
     * Saves a display-friendly log of each command: name, type, timestamp,
     * and old/new values where available. On reload, these become read-only
     * entries in the History panel (no undo/redo — live closures don't
     * survive serialization). New actions after load build a fresh chain.
     * @returns {Object} Serialized history data
     */
    serialize() {
        return {
            commands: this.mainBranch
                .map((id) => {
                    const cmd = this.commands.get(id);
                    if (!cmd) return null;
                    const entry = {
                        id: cmd.id,
                        name: cmd.name,
                        type: cmd.constructor?.name || 'Command',
                        timestamp: cmd.timestamp instanceof Date ? cmd.timestamp.toISOString() : cmd.timestamp,
                    };
                    // Persist old/new values for display (slider, toggle, dropdown)
                    if (cmd.oldValue !== undefined) entry.oldValue = cmd.oldValue;
                    if (cmd.newValue !== undefined) entry.newValue = cmd.newValue;
                    // GroupCommand: summarize as first→last value
                    if (cmd.commands && Array.isArray(cmd.commands)) {
                        entry.type = 'GroupCommand';
                        entry.childCount = cmd.commands.length;
                        const first = cmd.commands[0];
                        const last = cmd.commands[cmd.commands.length - 1];
                        if (first?.oldValue !== undefined) entry.oldValue = first.oldValue;
                        if (last?.newValue !== undefined) entry.newValue = last.newValue;
                    }
                    return entry;
                })
                .filter(Boolean),
            currentIndex: this.currentIndex,
        };
    }

    /**
     * Deserialize history from project load.
     * Creates read-only stub commands that display in the History panel
     * but cannot be undone/redone (the live closures are gone). New
     * commands executed after load are fully functional.
     * @param {Object} data - Serialized history data
     */
    deserialize(data) {
        if (!data || !Array.isArray(data.commands)) return;

        this.commands.clear();
        this.mainBranch = [];
        this.branches.clear();
        this.currentIndex = -1;

        for (const entry of data.commands) {
            if (!entry || !entry.id) continue;
            // Lightweight stub — enough for History panel display.
            // execute/undo are no-ops; the real values are already baked
            // into the dataset state that was deserialized alongside.
            const stub = new Command(entry.name || 'Unknown');
            stub.id = entry.id;
            stub.timestamp = entry.timestamp ? new Date(entry.timestamp) : new Date();
            stub.datasetId = this.datasetId;
            stub._restoredFromFile = true;
            if (entry.oldValue !== undefined) stub.oldValue = entry.oldValue;
            if (entry.newValue !== undefined) stub.newValue = entry.newValue;
            // No-op execute/undo — values are already applied
            stub.execute = () => {};
            stub.undo = () => {};
            this.commands.set(stub.id, stub);
            this.mainBranch.push(stub.id);
        }

        this.currentIndex = Math.min(
            typeof data.currentIndex === 'number' ? data.currentIndex : this.mainBranch.length - 1,
            this.mainBranch.length - 1
        );

        this._emitChanged();
    }

    /**
     * Create a branch to preserve future commands
     * @private
     */
    _createBranch() {
        if (this.currentIndex >= this.mainBranch.length - 1) return;

        const branchId = `branch_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`;
        const parentId = this.mainBranch[this.currentIndex] || null;
        const futureCommands = this.mainBranch.slice(this.currentIndex + 1);

        if (futureCommands.length > 0) {
            this.branches.set(branchId, {
                parentId,
                commands: futureCommands,
            });
        }

        this.mainBranch.length = this.currentIndex + 1;
    }

    /**
     * Trim history to max size
     * @private
     */
    _trimHistory() {
        while (this.mainBranch.length > this.maxHistorySize) {
            const oldestId = this.mainBranch.shift();
            this.commands.delete(oldestId);
            this.currentIndex--;
        }
    }

    /**
     * Emit history changed event
     * @private
     */
    _emitChanged() {
        eventBus.emit(DatasetHistoryEvents.CHANGED, {
            datasetId: this.datasetId,
            state: this.getState(),
        });
    }
}
