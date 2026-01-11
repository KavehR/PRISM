/**
 * Command Base Class for Undo/Redo System
 *
 * All undoable actions must extend this class and implement
 * execute() and undo() methods.
 *
 * @license MIT
 */

let commandIdCounter = 0;

export class Command {
    /**
     * @param {string} name - Display name for History panel
     */
    constructor(name) {
        this.id = `cmd_${++commandIdCounter}_${Date.now()}`;
        this.name = name;
        this.timestamp = new Date();
    }

    /**
     * Execute the command (apply the change)
     * @abstract
     */
    execute() {
        throw new Error('execute() must be implemented by subclass');
    }

    /**
     * Undo the command (revert the change)
     * @abstract
     */
    undo() {
        throw new Error('undo() must be implemented by subclass');
    }

    /**
     * Get a description for display
     * @returns {string}
     */
    getDescription() {
        return this.name;
    }

    /**
     * Serialize command for potential persistence
     * @returns {object}
     */
    serialize() {
        return {
            id: this.id,
            name: this.name,
            timestamp: this.timestamp.toISOString()
        };
    }
}
