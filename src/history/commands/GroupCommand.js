/**
 * Group Command - Batches multiple commands into single undo step
 *
 * Used for grouping slider drags where many intermediate values
 * should be treated as a single undoable action.
 *
 * @license MIT
 */

import { Command } from '../Command.js';

export class GroupCommand extends Command {
    /**
     * @param {string} name - Display name for the group
     * @param {Command[]} commands - Array of commands to group
     */
    constructor(name, commands) {
        super(name);
        this.commands = commands || [];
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

    /**
     * Get the first command's old value
     * @returns {*}
     */
    getFirstOldValue() {
        return this.commands.length > 0 ? this.commands[0].oldValue : undefined;
    }

    /**
     * Get the last command's new value
     * @returns {*}
     */
    getLastNewValue() {
        return this.commands.length > 0
            ? this.commands[this.commands.length - 1].newValue
            : undefined;
    }

    serialize() {
        return {
            ...super.serialize(),
            type: 'group',
            commandCount: this.commands.length,
            commands: this.commands.map(cmd => cmd.serialize())
        };
    }
}
