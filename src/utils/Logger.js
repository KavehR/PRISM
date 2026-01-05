/**
 * @module Logger
 * @description Centralized logging utility for PRISM
 *
 * Provides consistent logging across all modules with:
 * - Log levels (debug, info, warn, error)
 * - Namespaced loggers for module identification
 * - Performance timing utilities
 * - Conditional logging based on environment
 * - Log history for debugging
 *
 * @maintainer AI-optimized - Key concepts:
 *   - Log levels: Control verbosity per environment
 *   - Namespaces: Identify which module logged
 *   - Performance: Measure operation timing
 *   - History: Store recent logs for debugging
 *
 * @example
 * import { Logger, createLogger } from './Logger.js';
 *
 * // Create namespaced logger
 * const log = createLogger('VolumeRenderer');
 *
 * log.info('Initializing renderer');
 * log.debug('Shader compiled', { vertex: 100, fragment: 200 });
 * log.warn('Low memory', { available: '256MB' });
 * log.error('Failed to load texture', new Error('404'));
 *
 * // Measure performance
 * log.time('render');
 * // ... render operations
 * log.timeEnd('render'); // Logs: "VolumeRenderer render: 16.5ms"
 *
 * @license MIT
 */

// ============================================================================
// LOG LEVELS
// ============================================================================

/**
 * Log level constants
 * @enum {number}
 */
export const LogLevel = {
    NONE: 0,
    ERROR: 1,
    WARN: 2,
    INFO: 3,
    DEBUG: 4,
    TRACE: 5
};

/**
 * Log level names for display
 * @type {Object<number, string>}
 */
const LEVEL_NAMES = {
    [LogLevel.NONE]: 'NONE',
    [LogLevel.ERROR]: 'ERROR',
    [LogLevel.WARN]: 'WARN',
    [LogLevel.INFO]: 'INFO',
    [LogLevel.DEBUG]: 'DEBUG',
    [LogLevel.TRACE]: 'TRACE'
};

/**
 * Console methods per level
 * @type {Object<number, string>}
 */
const CONSOLE_METHODS = {
    [LogLevel.ERROR]: 'error',
    [LogLevel.WARN]: 'warn',
    [LogLevel.INFO]: 'info',
    [LogLevel.DEBUG]: 'log',
    [LogLevel.TRACE]: 'log'
};

/**
 * CSS styles for console output
 * @type {Object<number, string>}
 */
const LEVEL_STYLES = {
    [LogLevel.ERROR]: 'color: #ff4444; font-weight: bold;',
    [LogLevel.WARN]: 'color: #ffaa00; font-weight: bold;',
    [LogLevel.INFO]: 'color: #44aaff;',
    [LogLevel.DEBUG]: 'color: #888888;',
    [LogLevel.TRACE]: 'color: #666666; font-style: italic;'
};

// ============================================================================
// LOGGER CONFIGURATION
// ============================================================================

/**
 * Global logger configuration
 */
const config = {
    /** Current log level */
    level: LogLevel.INFO,

    /** Enable styled console output */
    useStyles: true,

    /** Enable timestamp in logs */
    showTimestamp: true,

    /** Maximum history size */
    maxHistory: 100,

    /** Log to history */
    keepHistory: true,

    /** Custom log handler */
    handler: null,

    /** Namespace filter (null = all, string = starts with, regex = match) */
    filter: null
};

/**
 * Log history storage
 * @type {Array<Object>}
 */
const history = [];

/**
 * Performance timers
 * @type {Map<string, number>}
 */
const timers = new Map();

// ============================================================================
// CONFIGURATION API
// ============================================================================

/**
 * Set global log level
 * @param {LogLevel|string} level - Log level (number or name)
 */
export function setLogLevel(level) {
    if (typeof level === 'string') {
        const upperLevel = level.toUpperCase();
        for (const [key, name] of Object.entries(LEVEL_NAMES)) {
            if (name === upperLevel) {
                config.level = parseInt(key);
                return;
            }
        }
        console.warn(`Unknown log level: ${level}`);
    } else {
        config.level = level;
    }
}

/**
 * Get current log level
 * @returns {LogLevel}
 */
export function getLogLevel() {
    return config.level;
}

/**
 * Configure logger options
 * @param {Object} options - Configuration options
 * @param {LogLevel} [options.level] - Log level
 * @param {boolean} [options.useStyles] - Use styled output
 * @param {boolean} [options.showTimestamp] - Show timestamps
 * @param {number} [options.maxHistory] - History size
 * @param {boolean} [options.keepHistory] - Enable history
 * @param {Function} [options.handler] - Custom log handler
 * @param {string|RegExp} [options.filter] - Namespace filter
 */
export function configureLogger(options) {
    Object.assign(config, options);
}

/**
 * Get log history
 * @param {number} [count] - Number of entries (default: all)
 * @returns {Array<Object>} Log entries
 */
export function getLogHistory(count) {
    if (count) {
        return history.slice(-count);
    }
    return [...history];
}

/**
 * Clear log history
 */
export function clearLogHistory() {
    history.length = 0;
}

// ============================================================================
// CORE LOGGING
// ============================================================================

/**
 * Check if namespace passes filter
 * @param {string} namespace - Logger namespace
 * @returns {boolean}
 */
function passesFilter(namespace) {
    if (!config.filter) return true;

    if (typeof config.filter === 'string') {
        return namespace.startsWith(config.filter);
    }

    if (config.filter instanceof RegExp) {
        return config.filter.test(namespace);
    }

    return true;
}

/**
 * Format timestamp
 * @returns {string}
 */
function getTimestamp() {
    const now = new Date();
    const h = now.getHours().toString().padStart(2, '0');
    const m = now.getMinutes().toString().padStart(2, '0');
    const s = now.getSeconds().toString().padStart(2, '0');
    const ms = now.getMilliseconds().toString().padStart(3, '0');
    return `${h}:${m}:${s}.${ms}`;
}

/**
 * Core log function
 * @param {LogLevel} level - Log level
 * @param {string} namespace - Logger namespace
 * @param {string} message - Log message
 * @param {any} [data] - Additional data
 */
function log(level, namespace, message, data) {
    // Check level
    if (level > config.level) return;

    // Check filter
    if (!passesFilter(namespace)) return;

    // Create entry
    const entry = {
        level,
        levelName: LEVEL_NAMES[level],
        namespace,
        message,
        data,
        timestamp: Date.now()
    };

    // Store in history
    if (config.keepHistory) {
        history.push(entry);
        if (history.length > config.maxHistory) {
            history.shift();
        }
    }

    // Custom handler
    if (config.handler) {
        config.handler(entry);
        return;
    }

    // Console output
    const method = CONSOLE_METHODS[level] || 'log';
    const timestamp = config.showTimestamp ? `[${getTimestamp()}] ` : '';
    const prefix = `${timestamp}[${namespace}]`;

    if (config.useStyles && typeof window !== 'undefined') {
        // Styled console output (browser)
        const style = LEVEL_STYLES[level] || '';
        if (data !== undefined) {
            console[method](`%c${prefix} ${message}`, style, data);
        } else {
            console[method](`%c${prefix} ${message}`, style);
        }
    } else {
        // Plain output (Node.js or disabled styles)
        const levelTag = `[${LEVEL_NAMES[level]}]`;
        if (data !== undefined) {
            console[method](`${timestamp}${levelTag} [${namespace}] ${message}`, data);
        } else {
            console[method](`${timestamp}${levelTag} [${namespace}] ${message}`);
        }
    }
}

// ============================================================================
// LOGGER CLASS
// ============================================================================

/**
 * Namespaced logger instance
 */
export class Logger {
    /**
     * Create a namespaced logger
     * @param {string} namespace - Logger namespace
     */
    constructor(namespace) {
        /**
         * Logger namespace
         * @type {string}
         */
        this.namespace = namespace;

        /**
         * Timer prefix for this logger
         * @type {string}
         * @private
         */
        this._timerPrefix = `${namespace}:`;
    }

    /**
     * Log at TRACE level
     * @param {string} message - Log message
     * @param {any} [data] - Additional data
     */
    trace(message, data) {
        log(LogLevel.TRACE, this.namespace, message, data);
    }

    /**
     * Log at DEBUG level
     * @param {string} message - Log message
     * @param {any} [data] - Additional data
     */
    debug(message, data) {
        log(LogLevel.DEBUG, this.namespace, message, data);
    }

    /**
     * Log at INFO level
     * @param {string} message - Log message
     * @param {any} [data] - Additional data
     */
    info(message, data) {
        log(LogLevel.INFO, this.namespace, message, data);
    }

    /**
     * Log at WARN level
     * @param {string} message - Log message
     * @param {any} [data] - Additional data
     */
    warn(message, data) {
        log(LogLevel.WARN, this.namespace, message, data);
    }

    /**
     * Log at ERROR level
     * @param {string} message - Log message
     * @param {any} [data] - Additional data (usually Error object)
     */
    error(message, data) {
        log(LogLevel.ERROR, this.namespace, message, data);
    }

    /**
     * Start a performance timer
     * @param {string} label - Timer label
     */
    time(label) {
        const key = this._timerPrefix + label;
        timers.set(key, performance.now());
    }

    /**
     * End a performance timer and log result
     * @param {string} label - Timer label
     * @returns {number|null} Elapsed time in ms, or null if timer not found
     */
    timeEnd(label) {
        const key = this._timerPrefix + label;
        const start = timers.get(key);

        if (start === undefined) {
            this.warn(`Timer not found: ${label}`);
            return null;
        }

        const elapsed = performance.now() - start;
        timers.delete(key);

        this.debug(`${label}: ${elapsed.toFixed(2)}ms`);
        return elapsed;
    }

    /**
     * Log a group of related messages
     * @param {string} label - Group label
     * @param {Function} fn - Function containing log calls
     */
    group(label, fn) {
        if (config.level < LogLevel.DEBUG) return;

        console.group(`[${this.namespace}] ${label}`);
        try {
            fn();
        } finally {
            console.groupEnd();
        }
    }

    /**
     * Log a collapsed group
     * @param {string} label - Group label
     * @param {Function} fn - Function containing log calls
     */
    groupCollapsed(label, fn) {
        if (config.level < LogLevel.DEBUG) return;

        console.groupCollapsed(`[${this.namespace}] ${label}`);
        try {
            fn();
        } finally {
            console.groupEnd();
        }
    }

    /**
     * Log a table (for arrays/objects)
     * @param {any} data - Data to display as table
     */
    table(data) {
        if (config.level < LogLevel.DEBUG) return;
        console.table(data);
    }

    /**
     * Assert condition and log error if false
     * @param {boolean} condition - Condition to check
     * @param {string} message - Error message if condition is false
     * @param {any} [data] - Additional data
     */
    assert(condition, message, data) {
        if (!condition) {
            this.error(`Assertion failed: ${message}`, data);
        }
    }

    /**
     * Create a child logger with extended namespace
     * @param {string} childNamespace - Child namespace
     * @returns {Logger} Child logger
     */
    child(childNamespace) {
        return new Logger(`${this.namespace}:${childNamespace}`);
    }
}

// ============================================================================
// FACTORY FUNCTION
// ============================================================================

/**
 * Create a namespaced logger
 * @param {string} namespace - Logger namespace
 * @returns {Logger} Logger instance
 */
export function createLogger(namespace) {
    return new Logger(namespace);
}

// ============================================================================
// GLOBAL LOGGER INSTANCE
// ============================================================================

/**
 * Default global logger
 * @type {Logger}
 */
export const logger = new Logger('PRISM');

// ============================================================================
// ENVIRONMENT AUTO-CONFIGURATION
// ============================================================================

// Auto-configure based on environment
(function autoConfig() {
    // Check for development mode
    const isDev = typeof window !== 'undefined' &&
        (window.location?.hostname === 'localhost' ||
         window.location?.hostname === '127.0.0.1');

    if (isDev) {
        config.level = LogLevel.DEBUG;
    }

    // Check for explicit debug flag
    if (typeof window !== 'undefined') {
        const urlParams = new URLSearchParams(window.location?.search || '');
        const debugParam = urlParams.get('debug');
        if (debugParam === 'true' || debugParam === '1') {
            config.level = LogLevel.TRACE;
        }
    }
})();

export default Logger;
