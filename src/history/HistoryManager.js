/**
 * History Manager - Undo/Redo System with Branching Support
 *
 * Implements the Command Pattern for undo/redo functionality.
 * Features:
 * - Linear undo/redo with Ctrl+Z/Ctrl+Y
 * - Branching history (preserves redo stack when making new changes after undo)
 * - Command grouping (batch slider drags into single undo step)
 * - Delete commands from history
 *
 * @license MIT
 */

import { eventBus } from '../utils/EventBus.js';
import { Command } from './Command.js';

// ============================================================================
// HISTORY EVENTS
// ============================================================================

export const HistoryEvents = {
    CHANGED: 'history:changed',
    UNDO: 'history:undo',
    REDO: 'history:redo',
    COMMAND_ADDED: 'history:command:added',
    COMMAND_DELETED: 'history:command:deleted',
    BRANCH_CREATED: 'history:branch:created'
};

// ============================================================================
// GROUP COMMAND
// ============================================================================

/**
 * Groups multiple commands into a single undoable action
 */
class GroupCommand extends Command {
    constructor(name, commands) {
        super(name);
        this.commands = commands;
    }

    execute() {
        this.commands.forEach(cmd => cmd.execute());
    }

    undo() {
        // Undo in reverse order
        for (let i = this.commands.length - 1; i >= 0; i--) {
            this.commands[i].undo();
        }
    }
}

// ============================================================================
// HISTORY MANAGER
// ============================================================================

class HistoryManager {
    constructor() {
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
         * Structure: { parentId: string, commands: string[] }
         * @type {Map<string, {parentId: string, commands: string[]}>}
         */
        this.branches = new Map();

        /**
         * Current position in history (-1 means no commands executed)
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
         * Maximum history size (prevent memory issues)
         * @type {number}
         */
        this.maxHistorySize = 100;

        this._initKeyboardShortcuts();
    }

    /**
     * Execute a new command and add to history
     * @param {Command} command - The command to execute
     */
    execute(command) {
        if (this.isExecuting) return;

        // If grouping, add to pending group and execute without history entry
        if (this.groupingActive) {
            this.pendingGroup.push(command);
            command.execute();
            return;
        }

        // If we're not at the end, create a branch to preserve future commands
        if (this.currentIndex < this.mainBranch.length - 1) {
            this._createBranch();
        }

        // Store and execute
        this.commands.set(command.id, command);
        this.mainBranch.push(command.id);
        this.currentIndex++;
        command.execute();

        // Trim history if too large
        this._trimHistory();

        // Notify listeners
        eventBus.emit(HistoryEvents.COMMAND_ADDED, { command });
        eventBus.emit(HistoryEvents.CHANGED, this.getState());
    }

    /**
     * Start grouping commands (e.g., for slider drag)
     * @param {string} name - Display name for the group
     */
    beginGroup(name) {
        if (this.groupingActive) {
            // Already grouping, end previous group first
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
            // Create group command (don't re-execute, commands already ran)
            const group = new GroupCommand(this.groupName, this.pendingGroup);

            // If not at end, create branch
            if (this.currentIndex < this.mainBranch.length - 1) {
                this._createBranch();
            }

            // Add to history without executing
            this.commands.set(group.id, group);
            this.mainBranch.push(group.id);
            this.currentIndex++;

            this._trimHistory();
            eventBus.emit(HistoryEvents.COMMAND_ADDED, { command: group });
            eventBus.emit(HistoryEvents.CHANGED, this.getState());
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
     */
    undo() {
        if (this.currentIndex < 0) return;
        if (this.isExecuting) return;

        // End any active grouping first
        if (this.groupingActive) {
            this.endGroup();
        }

        this.isExecuting = true;

        const commandId = this.mainBranch[this.currentIndex];
        const command = this.commands.get(commandId);

        if (command) {
            command.undo();
            this.currentIndex--;

            eventBus.emit(HistoryEvents.UNDO, { command });
            eventBus.emit(HistoryEvents.CHANGED, this.getState());
        }

        this.isExecuting = false;
    }

    /**
     * Redo the next command
     */
    redo() {
        if (this.currentIndex >= this.mainBranch.length - 1) return;
        if (this.isExecuting) return;

        this.isExecuting = true;

        this.currentIndex++;
        const commandId = this.mainBranch[this.currentIndex];
        const command = this.commands.get(commandId);

        if (command) {
            command.execute();

            eventBus.emit(HistoryEvents.REDO, { command });
            eventBus.emit(HistoryEvents.CHANGED, this.getState());
        }

        this.isExecuting = false;
    }

    /**
     * Jump to a specific point in history
     * @param {string} commandId - ID of the command to jump to
     */
    jumpTo(commandId) {
        const targetIndex = this.mainBranch.indexOf(commandId);
        if (targetIndex === -1) return;

        if (targetIndex < this.currentIndex) {
            // Undo to reach target
            while (this.currentIndex > targetIndex) {
                this.undo();
            }
        } else if (targetIndex > this.currentIndex) {
            // Redo to reach target
            while (this.currentIndex < targetIndex) {
                this.redo();
            }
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

        // If deleting current or future command, undo to before it
        while (this.currentIndex >= index) {
            this.undo();
        }

        // Remove from branch and commands map
        this.mainBranch.splice(index, 1);
        this.commands.delete(commandId);

        eventBus.emit(HistoryEvents.COMMAND_DELETED, { commandId });
        eventBus.emit(HistoryEvents.CHANGED, this.getState());

        return true;
    }

    /**
     * Clear all history
     */
    clear() {
        // Undo all commands
        while (this.currentIndex >= 0) {
            this.undo();
        }

        this.commands.clear();
        this.mainBranch = [];
        this.branches.clear();
        this.currentIndex = -1;

        eventBus.emit(HistoryEvents.CHANGED, this.getState());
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
                commands: futureCommands
            });

            eventBus.emit(HistoryEvents.BRANCH_CREATED, { branchId, parentId, commands: futureCommands });
        }

        // Truncate main branch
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
     * Initialize keyboard shortcuts
     * @private
     */
    _initKeyboardShortcuts() {
        document.addEventListener('keydown', (e) => {
            // Only handle if no input/textarea is focused
            const activeElement = document.activeElement;
            const isInputFocused = activeElement &&
                (activeElement.tagName === 'INPUT' ||
                 activeElement.tagName === 'TEXTAREA' ||
                 activeElement.isContentEditable);

            if (isInputFocused) return;

            if (e.ctrlKey && e.key === 'z') {
                e.preventDefault();
                this.undo();
            } else if (e.ctrlKey && e.key === 'y') {
                e.preventDefault();
                this.redo();
            }
        });
    }

    /**
     * Get current state for UI updates
     * @returns {Object} Current history state
     */
    getState() {
        return {
            commands: this.mainBranch.map(id => this.commands.get(id)).filter(Boolean),
            currentIndex: this.currentIndex,
            branches: Array.from(this.branches.entries()).map(([id, branch]) => ({
                id,
                parentId: branch.parentId,
                commands: branch.commands.map(cmdId => this.commands.get(cmdId)).filter(Boolean)
            })),
            canUndo: this.currentIndex >= 0,
            canRedo: this.currentIndex < this.mainBranch.length - 1,
            isGrouping: this.groupingActive
        };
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
}

// ============================================================================
// SINGLETON INSTANCE
// ============================================================================

export const historyManager = new HistoryManager();
