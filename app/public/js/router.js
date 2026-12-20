// Router für Pfad-URLs (History API). Interne Seitenlinks werden abgefangen, Zurück und Vor
// funktionieren. Nach einem Seitenwechsel bekommt die h1 den Fokus, damit Screenreader
// die neue Seite ansagen. Der Server kennt dieselben Routen (shared/routes.js).
import { matchRoute } from '../../shared/routes.js';
import { html, renderHtml } from './html.js';
import { clearNotice } from './notice.js';
import * as home from './views/home.js';
import * as loginConfirm from './views/login-confirm.js';
import * as loginForgot from './views/login-forgot.js';
import * as loginReset from './views/login-reset.js';
import * as login from './views/login.js';
import * as module from './views/module.js';
import * as practice from './views/practice.js';
import * as privacy from './views/privacy.js';
import * as progress from './views/progress.js';
import * as sheets from './views/sheets.js';
import * as terms from './views/terms.js';
import * as written from './views/written.js';
import * as notFound from './views/not-found.js';

/**
 * @typedef {object} View
 * @property {string} title Titel im Browser-Tab
 * @property {(root: HTMLElement, params: Record<string, string>, options: { refresh: boolean }) => (void | (() => void))} show
 *   zeichnet die Seite und gibt optional eine Aufräumfunktion zurück. refresh: dieselbe Seite neu
 *   (z. B. nach An- oder Abmelden in einem anderen Tab); sie darf den alten Inhalt bis zur neuen
 *   Antwort stehen lassen und die Scrollposition behalten
 */

/** @type {Record<string, View>} */
const VIEWS = { home, login, loginConfirm, loginForgot, loginReset, module, practice, privacy, progress, sheets, terms, written };

/** @type {(() => void) | void} */
let cleanup;
/** Zuletzt gezeichnete Seite (Pfad und Query); eine reine Sprungmarke zeichnet nicht neu */
let shownPage = '';

/** Pfad wie der Server ihn sieht (prozentkodierte Pfade wie /%6Cogin landen auf derselben Seite) */
function currentPathname() {
  try {
    return decodeURIComponent(location.pathname);
  } catch {
    return location.pathname;
  }
}

/** Markiert Links der Kopfzeile, die auf die aktuelle Seite zeigen (aria-current). */
function markCurrentLinks() {
  for (const link of document.querySelectorAll('.topbar a[href]')) {
    if (!(link instanceof HTMLAnchorElement) || link.classList.contains('brand')) continue;
    if (link.pathname === location.pathname) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  }
}

/**
 * @param {{ focus: boolean, scroll?: boolean, refresh?: boolean }} options focus: Überschrift
 *   fokussieren; scroll: nach oben (Standard wie focus); refresh: dieselbe Seite neu zeichnen
 */
function showCurrent({ focus, scroll = focus, refresh = false }) {
  const root = document.getElementById('app');
  if (!root) return;
  const previousCleanup = cleanup;
  cleanup = undefined;
  if (typeof previousCleanup === 'function') previousCleanup();
  shownPage = location.pathname + location.search;
  clearNotice();

  const match = matchRoute(currentPathname());
  const view = match ? VIEWS[match.name] : notFound;
  document.title = view.title === 'StudyMate' ? 'StudyMate' : `${view.title} · StudyMate`;
  try {
    cleanup = view.show(root, match?.params ?? {}, { refresh });
  } catch (error) {
    // Ein Fehler in einer Ansicht darf keine halbe Seite hinterlassen
    console.error(error);
    document.title = 'Something went wrong · StudyMate';
    renderHtml(root, html`
      <div class="page page-center">
        <h1 class="display-title" tabindex="-1">Something went wrong.</h1>
        <p class="lead">Reload the page and try again.</p>
      </div>
    `);
  }
  markCurrentLinks();

  if (scroll) window.scrollTo(0, 0);
  if (focus) {
    const heading = root.querySelector('h1');
    if (heading instanceof HTMLElement) heading.focus({ preventScroll: !scroll });
  }
}

/**
 * Zeichnet die aktuelle Seite neu (z. B. nach An- oder Abmelden in einem anderen Tab), ohne zu
 * scrollen. Lag der Fokus in der Seite, geht er auf die Überschrift statt verloren.
 */
export function refreshView() {
  const root = document.getElementById('app');
  showCurrent({ focus: Boolean(root?.contains(document.activeElement)), scroll: false, refresh: true });
}

/** @param {string} path Pfad mit Query und Sprungmarke */
export function navigate(path) {
  const target = new URL(path, location.origin);
  if (target.pathname + target.search + target.hash === location.pathname + location.search + location.hash) return;
  history.pushState(null, '', target.pathname + target.search + target.hash);
  showCurrent({ focus: true });
}

/**
 * Nur Seiten der App abfangen: gleiche Origin, kein Dateiname, nicht /api/.
 * @param {URL} url
 */
function isAppPage(url) {
  return url.origin === location.origin && !/\.[a-z0-9]+$/i.test(url.pathname) && !url.pathname.startsWith('/api/');
}

export function startRouter() {
  document.addEventListener('click', (event) => {
    if (event.defaultPrevented || event.button !== 0) return;
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    const link = event.target instanceof Element ? event.target.closest('a[href]') : null;
    if (!(link instanceof HTMLAnchorElement) || link.target || link.hasAttribute('download')) return;
    const url = new URL(link.href);
    if (!isAppPage(url)) return;
    // Sprungmarke auf derselben Seite: dem Browser überlassen
    if (url.pathname === location.pathname && url.search === location.search && url.hash) return;
    event.preventDefault();
    navigate(url.pathname + url.search + url.hash);
  });
  // Nur die Sprungmarke hat sich geändert: Seite und Eingaben bleiben. Ausnahme: ein neuer
  // Anmeldelink (#token=…), z. B. in die Adresszeile einer offenen Bestätigungsseite eingefügt
  const onHistory = () => {
    if (location.pathname + location.search === shownPage && !/(?:^#|&)token=/.test(location.hash)) return;
    showCurrent({ focus: true });
  };
  window.addEventListener('popstate', onHistory);
  window.addEventListener('hashchange', onHistory);
  showCurrent({ focus: false });
}
