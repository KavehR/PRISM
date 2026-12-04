/**
 * AboutSplash.js - The About box as the start's splash (Kaveh 2026-12-04, "Ajoute le logo animé de PRISM dans les
 * About PRISM splashes"): over the page, the deployment's animated logo (its splash video, else its picture, as the
 * start shows it), its name, and the About paragraphs under them (profile.js: aboutParagraphs, a spin-off's
 * spinoffAboutParagraphs), a paragraph's lines one under the other; a click anywhere or Escape closes it. Logo menu >
 * About PRISM and About > About PRISM, in prism-app and the spin-offs (Panels.js showAbout).
 *
 * @license MIT
 */
import { codeUrl } from '../../utils/appUrls.js';

const FADE_MS = 300;
// The one shown (a second ask replaces it)
let shown = null;

const escapeHtml = (text) =>
    String(text).replace(
        /[&<>"']/g,
        (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]
    );

/** A paragraph's lines one under the other, a line's own breaks too (a spin-off's credits, as the alert showed them) */
const aboutLines = (lines) =>
    lines
        .flatMap((line) => String(line).split('\n'))
        .map(escapeHtml)
        .join('<br>');

/**
 * @param {Object} profile - The deployment profile (profile.js): its logo, organisation and name
 * @param {string[][]} paragraphs - The About box's lines, by paragraph
 * @returns {{element: HTMLElement, close: Function}} The splash shown
 */
export function showAboutSplash(profile, paragraphs) {
    shown?.close(true);
    const logo = profile.logo ?? {};
    const src = codeUrl(logo.splash || logo.menu || '');
    const video = logo.splashType !== 'image' && /\.(mp4|webm)$/i.test(logo.splash || '');
    const element = document.createElement('div');
    element.className = 'prism-about-splash';
    element.setAttribute('role', 'dialog');
    element.setAttribute('aria-modal', 'true');
    element.setAttribute('aria-label', `About ${profile.name}`);
    element.innerHTML = `
        <div class="prism-splash-content">
            ${
                video
                    ? `<video class="prism-splash-logo" src="${escapeHtml(src)}" autoplay muted loop playsinline></video>`
                    : `<img class="prism-splash-logo" src="${escapeHtml(src)}" alt="">`
            }
            <div class="prism-splash-text">
                <h1 class="prism-splash-title">${escapeHtml([profile.organisation, profile.name].filter(Boolean).join(' '))}</h1>
                ${paragraphs.map((lines) => `<p class="prism-about-lines">${aboutLines(lines)}</p>`).join('')}
            </div>
        </div>
        <p class="prism-splash-status">Click or press Escape to close</p>`;

    const onKey = (event) => {
        if (event.key !== 'Escape') return;
        event.stopPropagation();
        close();
    };
    let closing = false;
    function close(now = false) {
        if (closing) return;
        closing = true;
        window.removeEventListener('keydown', onKey, true);
        if (shown?.element === element) shown = null;
        element.classList.remove('visible');
        if (now) element.remove();
        else setTimeout(() => element.remove(), FADE_MS);
    }
    element.addEventListener('click', () => close());
    window.addEventListener('keydown', onKey, true);
    document.body.appendChild(element);
    // Faded in from the next frame
    requestAnimationFrame(() => element.classList.add('visible'));
    shown = { element, close };
    return shown;
}
