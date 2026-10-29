// Router für Pfad-URLs (History API). Interne Links werden abgefangen, Zurück und Vor
// funktionieren. Nach einem Seitenwechsel bekommt die h1 den Fokus, damit Screenreader
// die neue Seite ansagen. Der Server kennt dieselben Routen (shared/routes.js).
import { matchRoute } from '../../shared/routes.js';
import * as home from './views/home.js';
import * as loginConfirm from './views/login-confirm.js';
import * as login from './views/login.js';
import * as notFound from './views/not-found.js';

/**
 * @typedef {object} View
 * @property {string} title Titel im Browser-Tab
 * @property {(root: HTMLElement, params: Record<string, string>) => (void | (() => void))} show
 *   zeichnet die Seite und gibt optional eine Aufräumfunktion zurück
 */

/** @type {Record<string, View>} */
const VIEWS = { home, login, loginConfirm };

/** Markiert Links der Kopfzeile, die auf die aktuelle Seite zeigen (aria-current). */
function markCurrentLinks() {
  for (const link of document.querySelectorAll('.topbar a[href]')) {
    if (!(link instanceof HTMLAnchorElement) || link.classList.contains('brand')) continue;
    if (link.pathname === location.pathname) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  }
}

/** @type {(() => void) | void} */
let cleanup;

/** @param {{ focus: boolean }} options */
function showCurrent({ focus }) {
  const root = document.getElementById('app');
  if (!root) return;
  if (typeof cleanup === 'function') cleanup();

  const match = matchRoute(location.pathname);
  const view = match ? VIEWS[match.name] : notFound;
  document.title = view.title === 'StudyMate' ? 'StudyMate' : `${view.title} · StudyMate`;
  cleanup = view.show(root, match?.params ?? {});
  markCurrentLinks();

  if (focus) {
    window.scrollTo(0, 0);
    const heading = root.querySelector('h1');
    if (heading instanceof HTMLElement) heading.focus();
  }
}

/** @param {string} path */
export function navigate(path) {
  if (path === location.pathname + location.search) return;
  history.pushState(null, '', path);
  showCurrent({ focus: true });
}

export function startRouter() {
  document.addEventListener('click', (event) => {
    if (event.defaultPrevented || event.button !== 0) return;
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    const link = event.target instanceof Element ? event.target.closest('a[href]') : null;
    if (!(link instanceof HTMLAnchorElement) || link.target || link.hasAttribute('download')) return;
    const url = new URL(link.href);
    if (url.origin !== location.origin) return;
    // Sprungmarke auf derselben Seite: dem Browser überlassen
    if (url.pathname === location.pathname && url.hash) return;
    event.preventDefault();
    navigate(url.pathname + url.search);
  });
  window.addEventListener('popstate', () => showCurrent({ focus: true }));
  showCurrent({ focus: false });
}
