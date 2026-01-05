/**
 * @module SplashScreen
 * @description Splash screen shown during application loading
 *
 * Features:
 * - Large logo display
 * - Progress bar with status text
 * - Fade out animation when loading complete
 *
 * @example
 * import { SplashScreen } from './SplashScreen.js';
 *
 * const splash = new SplashScreen({
 *     logoUrl: 'logo/prism_logo_640x640.png',
 *     title: 'PRISM',
 *     subtitle: 'Scientific Visualization Platform'
 * });
 *
 * splash.show();
 * splash.setProgress(50, 'Loading shaders...');
 * splash.hide(); // Fades out
 *
 * @license MIT
 */

import { eventBus } from '../../utils/EventBus.js';
import { createLogger } from '../../utils/Logger.js';

const log = createLogger('SplashScreen');

// ============================================================================
// SPLASH SCREEN EVENTS
// ============================================================================

export const SplashScreenEvents = {
    SHOWN: 'splash:shown',
    HIDDEN: 'splash:hidden',
    PROGRESS: 'splash:progress'
};

// ============================================================================
// SPLASH SCREEN CLASS
// ============================================================================

export class SplashScreen {
    /**
     * Create a SplashScreen
     * @param {Object} [options={}] - Configuration options
     * @param {string} [options.logoUrl='logo/prism_logo_640x640.png'] - Logo image URL
     * @param {string} [options.title='PRISM'] - Application title
     * @param {string} [options.subtitle=''] - Subtitle text
     * @param {number} [options.fadeOutDuration=500] - Fade out duration in ms
     */
    constructor(options = {}) {
        this.options = {
            logoUrl: options.logoUrl || 'logo/prism_logo_animated.mp4',
            logoType: options.logoType || 'video', // 'video' or 'image'
            title: options.title || 'CIESM PRISM',
            subtitle: options.subtitle || 'Platform for Real-time Interactive Scientific Multi-dimensional visualization',
            fadeOutDuration: options.fadeOutDuration || 500
        };

        /**
         * Root element
         * @type {HTMLElement|null}
         */
        this.element = null;

        /**
         * Progress bar element
         * @type {HTMLElement|null}
         */
        this.progressBar = null;

        /**
         * Status text element
         * @type {HTMLElement|null}
         */
        this.statusText = null;

        /**
         * Current progress (0-100)
         * @type {number}
         */
        this.progress = 0;

        /**
         * Whether splash is visible
         * @type {boolean}
         */
        this.visible = false;

        this._createElement();
    }

    /**
     * Create the splash screen DOM element
     * @private
     */
    _createElement() {
        this.element = document.createElement('div');
        this.element.className = 'prism-splash';

        // Create logo element based on type
        let logoHtml;
        if (this.options.logoType === 'video') {
            logoHtml = `
                <video class="prism-splash-logo" autoplay muted loop playsinline>
                    <source src="${this.options.logoUrl}" type="video/mp4">
                </video>
            `;
        } else {
            logoHtml = `<img class="prism-splash-logo" src="${this.options.logoUrl}" alt="PRISM Logo">`;
        }

        this.element.innerHTML = `
            <div class="prism-splash-content">
                ${logoHtml}
                <div class="prism-splash-text">
                    <h1 class="prism-splash-title">${this.options.title}</h1>
                    <p class="prism-splash-subtitle">${this.options.subtitle}</p>
                </div>
            </div>
            <div class="prism-splash-footer">
                <div class="prism-splash-progress">
                    <div class="prism-splash-progress-bar"></div>
                </div>
                <p class="prism-splash-status">Initializing...</p>
            </div>
        `;

        this.progressBar = this.element.querySelector('.prism-splash-progress-bar');
        this.statusText = this.element.querySelector('.prism-splash-status');
        this.logoElement = this.element.querySelector('.prism-splash-logo');
    }

    /**
     * Show the splash screen
     */
    show() {
        if (this.visible) return;

        document.body.appendChild(this.element);
        this.visible = true;

        log.debug('Splash screen shown');
        eventBus.emit(SplashScreenEvents.SHOWN);
    }

    /**
     * Hide the splash screen with fade out animation
     * @returns {Promise<void>} Resolves when fade out complete
     */
    hide() {
        return new Promise((resolve) => {
            if (!this.visible) {
                resolve();
                return;
            }

            this.element.classList.add('fade-out');

            setTimeout(() => {
                if (this.element.parentNode) {
                    this.element.parentNode.removeChild(this.element);
                }
                this.element.classList.remove('fade-out');
                this.visible = false;

                log.debug('Splash screen hidden');
                eventBus.emit(SplashScreenEvents.HIDDEN);
                resolve();
            }, this.options.fadeOutDuration);
        });
    }

    /**
     * Set progress value and status text
     * @param {number} percent - Progress percentage (0-100)
     * @param {string} [status] - Status message
     */
    setProgress(percent, status) {
        this.progress = Math.max(0, Math.min(100, percent));

        if (this.progressBar) {
            this.progressBar.style.width = `${this.progress}%`;
        }

        if (status && this.statusText) {
            this.statusText.textContent = status;
        }

        eventBus.emit(SplashScreenEvents.PROGRESS, {
            percent: this.progress,
            status
        });
    }

    /**
     * Set only the status text
     * @param {string} status - Status message
     */
    setStatus(status) {
        if (this.statusText) {
            this.statusText.textContent = status;
        }
    }

    /**
     * Check if splash is visible
     * @returns {boolean}
     */
    isVisible() {
        return this.visible;
    }

    /**
     * Dispose of splash screen
     */
    dispose() {
        if (this.element && this.element.parentNode) {
            this.element.parentNode.removeChild(this.element);
        }
        this.element = null;
        this.progressBar = null;
        this.statusText = null;
        this.visible = false;
        log.debug('Splash screen disposed');
    }
}

export default SplashScreen;
