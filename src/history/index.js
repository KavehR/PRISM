/**
 * History Module - Undo/Redo System
 *
 * Exports all history-related classes and the singleton manager.
 *
 * @example
 * import { historyManager, SliderCommand } from './history/index.js';
 *
 * // Create and execute a command
 * const cmd = new SliderCommand('Threshold', 0.3, 0.5, (val) => setThreshold(val));
 * historyManager.execute(cmd);
 *
 * // Undo/Redo
 * historyManager.undo();
 * historyManager.redo();
 *
 * @license MIT
 */

export { Command } from './Command.js';
export { historyManager, HistoryEvents } from './HistoryManager.js';
export { SliderCommand, ToggleCommand, DropdownCommand, GroupCommand } from './commands/index.js';
