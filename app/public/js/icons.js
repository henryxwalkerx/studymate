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

/** Flamme der Lernserie: zwei gefüllte Formen, die Farben stehen in css/progress.css */
export const flame = raw('<svg class="flame" viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path class="flame-outer" d="M12.6 1.5c.5 3.3-1 5-2.6 6.8C8.6 9.8 7.9 8.9 7.6 7.2 5.3 9.2 4 11.9 4 14.7 4 19.3 7.6 22.5 12 22.5s8-3.2 8-7.8c0-5.2-3.5-9.8-7.4-13.2Z"/><path class="flame-core" d="M12.2 11.5c.3 2-1.1 2.8-2.2 4.1-.6.7-1 1.5-1 2.4 0 1.9 1.4 3.2 3.1 3.2s3.1-1.3 3.1-3.3c0-2.5-1.4-4.7-3-6.4Z"/></svg>');

export const icons = {
  moon: svg('<path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z"/>'),
  search: svg('<circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/>'),
  check: svg('<path d="M20 6 9 17l-5-5"/>'),
  cross: svg('<path d="M18 6 6 18M6 6l12 12"/>'),
  upload: svg('<path d="M12 19V5"/><path d="m5 12 7-7 7 7"/>', 28),
  trend: svg('<path d="M3 17l6-6 4 4 8-8"/><path d="M14 7h7v7"/>'),
  cards: svg('<rect x="3" y="7" width="13" height="13" rx="2"/><path d="M8 4h10a2 2 0 0 1 2 2v10"/>'),
  choice: svg('<path d="m3 6 2 2 3-4"/><path d="M12 6h9"/><path d="m3 17 2 2 3-4"/><path d="M12 17h9"/>'),
  pen: svg('<path d="M4 20h4L19 9a2.8 2.8 0 0 0-4-4L4 16Z"/><path d="m13.5 6.5 4 4"/>'),
  chevron: svg('<path d="m6 9 6 6 6-6"/>'),
  left: svg('<path d="M20 12H4"/><path d="m10 6-6 6 6 6"/>'),
  right: svg('<path d="M4 12h16"/><path d="m14 6 6 6-6 6"/>'),
  shuffle: svg('<path d="M3 6h3.5L17 18h4"/><path d="M3 18h3.5l3-3.4"/><path d="M14 9.4 17 6h4"/><path d="m18.5 3.5 2.5 2.5-2.5 2.5"/><path d="m18.5 15.5 2.5 2.5-2.5 2.5"/>'),
  undo: svg('<path d="M8 5 4 9l4 4"/><path d="M4 9h10a5 5 0 0 1 0 10h-3"/>'),
  bulb: svg('<path d="M9 18h6"/><path d="M10 21h4"/><path d="M8.5 15a6 6 0 1 1 7 0v0H8.5Z"/>'),
  file: svg('<path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8Z"/><path d="M14 3v5h5"/>'),
};
