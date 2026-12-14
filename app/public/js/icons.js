// Icons als SVG (Strichstärke und Formen wie in Lernfluss). Immer aria-hidden:
// Die Bedeutung steht daneben als Text.
import { raw } from './html.js';

/**
 * @param {string} paths
 * @param {number} [size]
 */
function svg(paths, size = 20) {
  return raw(
    `<svg class="icon" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor"`
      + ` stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">${paths}</svg>`,
  );
}

export const icons = {
  moon: svg('<path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z"/>'),
  search: svg('<circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/>'),
  check: svg('<path d="M20 6 9 17l-5-5"/>'),
  cross: svg('<path d="M18 6 6 18M6 6l12 12"/>'),
  upload: svg('<path d="M12 19V5"/><path d="m5 12 7-7 7 7"/>', 28),
  trend: svg('<path d="M3 17l6-6 4 4 8-8"/><path d="M14 7h7v7"/>'),
  file: svg('<path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8Z"/><path d="M14 3v5h5"/>'),
};
