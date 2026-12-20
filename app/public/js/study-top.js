// Kopf der Lernseiten: links das Menü mit den Lernmodi des Moduls, in der Mitte Stand und
// Überschrift, rechts das Kreuz zurück zum Modul. Die Kopfzeile der Website tritt zurück
// (body.study-mode), damit nur die Karte zählt.
import { modulePath } from '../../shared/modules.js';
import { html, renderHtml } from './html.js';
import { icons } from './icons.js';

/** @typedef {'practice' | 'written' | 'terms'} Mode */

/** @type {Record<Mode, { name: string, icon: import('./html.js').SafeHtml }>} */
export const MODES = {
  practice: { name: 'Multiple choice', icon: icons.choice },
  written: { name: 'Written part', icon: icons.pen },
  terms: { name: 'Key terms', icon: icons.cards },
};

/** @param {Mode} mode */
export function modeMenu(mode) {
  const { name, icon } = MODES[mode];
  return html`
    <details class="mode-menu">
      <summary class="mode-summary">${icon}<span class="mode-name">${name}</span><span class="visually-hidden">, switch study mode</span>${icons.chevron}</summary>
      <ul class="mode-list" data-mode="${mode}"></ul>
    </details>`;
}

/**
 * @param {HTMLElement} root Seite mit modeMenu()
 * @param {string} number
 * @param {AbortSignal} signal endet mit der Seite
 * @returns {() => void} beim Verlassen der Seite
 */
export function enterStudyMode(root, number, signal) {
  document.body.classList.add('study-mode');
  const menu = /** @type {HTMLDetailsElement} */ (root.querySelector('.mode-menu'));
  const list = /** @type {HTMLElement} */ (menu.querySelector('.mode-list'));
  const back = html`<li><a class="mode-link" href="${modulePath(number)}">${icons.left}Module overview</a></li>`;
  let loaded = false;

  // Erst beim Öffnen: Was es zum Modul gibt, weiss der Server; gezeigt wird nur das
  menu.addEventListener('toggle', async () => {
    if (!menu.open || loaded) return;
    loaded = true;
    renderHtml(list, back);
    try {
      const res = await fetch(`/api/modules/${number}`, { cache: 'no-store', signal });
      if (!res.ok) throw new Error(`Status ${res.status}`);
      const data = /** @type {import('./views/module.js').ModuleLookup} */ (await res.json());
      const counts = { practice: data.practice?.total ?? 0, written: data.study?.written ?? 0, terms: data.study?.terms ?? 0 };
      const modes = /** @type {Mode[]} */ (Object.keys(MODES)).filter((mode) => counts[mode] > 0);
      renderHtml(list, html`
        ${modes.map((mode) => html`<li><a class="mode-link" href="${modulePath(number, mode)}"${mode === list.dataset.mode ? html` aria-current="page"` : ''}>${MODES[mode].icon}${MODES[mode].name}</a></li>`)}
        ${back}`);
    } catch {
      // Ohne Verbindung bleibt der Weg zurück; beim nächsten Öffnen ein neuer Versuch
      loaded = false;
    }
  }, { signal });
  document.addEventListener('click', (event) => {
    if (menu.open && event.target instanceof Node && !menu.contains(event.target)) menu.open = false;
  }, { signal });
  menu.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape' || !menu.open) return;
    menu.open = false;
    menu.querySelector('summary')?.focus();
  }, { signal });
  return () => document.body.classList.remove('study-mode');
}
