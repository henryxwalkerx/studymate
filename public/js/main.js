/* =========================================================
   Lernfluss – Einstieg: Hash-Router und Farbschema
   ========================================================= */

import { esc, icon } from './core.js';
import { renderHome } from './views/home.js';
import { renderSet } from './views/set.js';
import { renderEditor } from './views/editor.js';
import { renderLearn } from './views/learn.js';

const app = document.getElementById('app');

const routes = [
  [/^#\/?$/, renderHome],
  [/^#\/new$/, (ctx) => renderEditor(ctx, null)],
  [/^#\/set\/([^/]+)$/, renderSet],
  [/^#\/set\/([^/]+)\/edit$/, renderEditor],
  [/^#\/set\/([^/]+)\/learn$/, renderLearn],
  [/^#\/set\/([^/]+)\/review$/, (ctx, id) => renderLearn(ctx, id, 'review')],
];

// Scrollposition pro Verlaufseintrag selbst verwalten (für „Zurück“).
if ('scrollRestoration' in history) history.scrollRestoration = 'manual';

let navToken = 0;
let cleanups = [];
let leaveGuard = null;
let guardOpen = false;
let guardDialog = null; // Dialog der laufenden Rückfrage
let currentHash = null;
let currentPos = -1; // Position des angezeigten Verlaufseintrags (history.state.pos)
let ignoreHash = null; // hashchange, den wir beim Abbrechen selbst auslösen
let sameUrlReturn = false; // Abbrechen springt auf einen Eintrag mit derselben Adresse: dort kommt kein hashchange, nur popstate
let pendingHash = null; // replaceHash während der Rückfrage – gilt erst, wenn man bleibt
let ignoreTimer = 0;
let scrollTimer = 0;
let shownPos = -1; // Position des Eintrags, den der Browser zuletzt gezeigt hat (auch während einer Rückfrage)
let jumpFrom = -1; // Position, von der „Abbrechen“ zurückspringt
let ownGone = false; // während der Rückfrage hat ein neuer Eintrag den der Ansicht verdrängt
let shownHash = null; // Adresse, die der Browser zuletzt gezeigt hat (für Sprünge ohne hashchange)

const locationHash = () => location.hash || '#/';

/** Ergänzt den aktuellen Verlaufseintrag um Daten, ohne einen neuen anzulegen. */
function patchState(data) {
  history.replaceState({ ...(history.state || {}), ...data }, '');
}

/** Neuer Eintrag (Link, eingetippte Adresse …): Er folgt auf den, von dem aus navigiert wurde. */
function stampEntry() {
  if (typeof history.state?.pos !== 'number') {
    patchState({ pos: shownPos + 1 });
    // Ein neuer Eintrag ersetzt alle ab seiner Position – während der Rückfrage evtl. auch den der Ansicht
    if (guardOpen && history.state.pos <= currentPos) ownGone = true;
  }
  shownPos = history.state.pos;
  shownHash = locationHash();
}

/** Ändert die Adresse des aktuellen Eintrags, ohne neu zu rendern. */
function setCurrentHash(next) {
  history.replaceState(history.state, '', next);
  currentHash = shownHash = locationHash();
  updateNav(currentHash);
}

async function router() {
  const hash = locationHash();
  stampEntry();
  if (ignoreHash !== null) {
    // Noch auf dem Eintrag, von dem aus zurückgesprungen wird: Dieser hashchange stammt von davor – weiter warten
    if (history.state.pos === jumpFrom) return;
    const expected = ignoreHash;
    ignoreHash = null;
    clearTimeout(ignoreTimer);
    if (hash === expected) {
      // Zurück beim Eintrag der aktuellen Ansicht: eine inzwischen gewünschte Adresse nachtragen
      if (pendingHash !== null) setCurrentHash(pendingHash);
      pendingHash = null;
      return;
    }
    if (leaveGuard) {
      // Den Eintrag gibt es nicht mehr (z. B. während der Rückfrage eine Adresse eingetippt): wieder anlegen –
      // oder den Eintrag umschreiben, der seinen Platz bekommen hat – und bleiben, sonst fragt jedes „Abbrechen“ wieder.
      if (history.state.pos !== currentPos) {
        history.pushState({ pos: history.state.pos + 1 }, '', expected);
        currentPos = shownPos = history.state.pos;
      }
      setCurrentHash(pendingHash ?? expected);
      pendingHash = null;
      return;
    }
    // Die Ansicht hat inzwischen selbst losgelassen (z. B. „Speichern“ ist fertig) – der Adresse folgen.
    pendingHash = null;
  }
  clearTimeout(scrollTimer);

  if (guardOpen) {
    // Während der Rückfrage zurück auf den Eintrag der Ansicht (z. B. „Vor“ nach „Zurück“): gilt als „Abbrechen“
    if (hash === currentHash && history.state?.pos === currentPos) guardDialog?.close();
    return;
  }

  // Ungespeicherte Änderungen? Erst nachfragen – der Verlauf bleibt dabei unangetastet. Auch auf einem anderen
  // Eintrag mit derselben Adresse (zwei schnelle „Zurück“ über Bearbeiten → Set → Bearbeiten): Neu zeichnen hieße verwerfen.
  if (leaveGuard && currentHash !== null && (hash !== currentHash || history.state.pos !== currentPos)) {
    guardOpen = true;
    ownGone = false;
    let ok = false;
    try {
      const before = new Set(document.querySelectorAll('dialog[open]'));
      const answer = leaveGuard();
      guardDialog = [...document.querySelectorAll('dialog[open]')].find((dialog) => !before.has(dialog)) || null;
      ok = await answer;
    } finally {
      guardOpen = false;
      guardDialog = null;
    }
    if (!ok && !leaveGuard) {
      // Während der Rückfrage hat die Ansicht selbst losgelassen (z. B. „Speichern“ ist fertig und hat
      // weitergeleitet): nicht zurückspringen, sondern der aktuellen Adresse folgen.
      pendingHash = null;
      router();
      return;
    }
    if (!ok) {
      // Zurück zum Eintrag der aktuellen Ansicht
      stampEntry();
      const pos = history.state.pos;
      if (ownGone && pos !== currentPos) {
        // Den eigenen Eintrag gibt es nicht mehr – nicht ins Leere springen, sondern hier bleiben
        if (locationHash() !== currentHash) history.pushState({ pos: pos + 1 }, '', currentHash);
        currentPos = shownPos = history.state.pos;
        setCurrentHash(pendingHash ?? currentHash);
        pendingHash = null;
        return;
      }
      if (pos !== currentPos) {
        jumpFrom = pos;
        ignoreHash = currentHash;
        sameUrlReturn = locationHash() === currentHash;
        clearTimeout(ignoreTimer);
        ignoreTimer = setTimeout(() => {
          // Nichts gekommen: Der Sprung ging ins Leere oder auf einen fremden Eintrag mit derselben Adresse
          ignoreHash = null;
          if (locationHash() === currentHash) {
            // Auf dem eigenen Eintrag – oder auf einem mit derselben Adresse (der eigene ist weg): hierbleiben
            stampEntry();
            currentPos = history.state.pos;
            if (pendingHash !== null) setCurrentHash(pendingHash);
          } else if (!guardOpen) {
            // Den eigenen Eintrag gibt es so nicht mehr: neu anlegen, damit Adresse und Ansicht zusammenpassen
            stampEntry();
            history.pushState({ pos: history.state.pos + 1 }, '', currentHash);
            currentPos = shownPos = history.state.pos;
            setCurrentHash(pendingHash ?? currentHash);
          }
          pendingHash = null;
        }, 1000);
        history.go(currentPos - pos);
      } else {
        setCurrentHash(pendingHash ?? currentHash);
        pendingHash = null;
      }
      return;
    }
    pendingHash = null; // die Ansicht wird verlassen – ihr Eintrag bleibt, wie er war
    leaveGuard = null;
    router();
    return;
  }

  currentPos = history.state.pos;
  const changed = hash !== currentHash;
  currentHash = hash;
  leaveGuard = null;
  pendingHash = null;
  for (const dialog of document.querySelectorAll('dialog[open]')) dialog.close();
  for (const fn of cleanups.splice(0)) {
    try {
      fn();
    } catch (err) {
      console.error(err);
    }
  }
  document.body.classList.remove('focus-mode');
  const token = ++navToken;
  updateNav(hash);

  const route = routes.find(([pattern]) => pattern.test(hash));
  if (!route) {
    replaceRoute('#/');
    return;
  }

  const ctx = {
    app,
    isCurrent: () => token === navToken,
    onCleanup: (fn) => {
      if (token === navToken) cleanups.push(fn);
    },
    setLeaveGuard: (fn) => {
      if (token === navToken) leaveGuard = fn;
    },
    setFocusMode: (on) => {
      if (token === navToken) document.body.classList.toggle('focus-mode', on);
    },
    refresh: () => {
      if (token === navToken) router();
    },
    /** Ersetzt den aktuellen Eintrag durch eine andere Seite (z. B. nach dem Löschen) – „Zurück“ führt nicht dorthin. */
    replace: (next) => {
      if (token === navToken) replaceRoute(next);
    },
    /** Ändert nur die Adresse (ohne neu zu rendern), z. B. #/new → #/set/<id>/edit nach dem ersten Speichern. */
    replaceHash: (next) => {
      if (token !== navToken) return;
      // Während der Rückfrage (oder dem Rücksprung danach) steht noch das Ziel in der Adresse – ebenso, wenn
      // eine Navigation sie schon geändert hat, ihr hashchange aber noch aussteht. Dessen Eintrag nicht
      // überschreiben, sondern nachtragen, sobald wir wieder auf dem eigenen sind.
      if (guardOpen || ignoreHash !== null || locationHash() !== currentHash) pendingHash = next;
      else setCurrentHash(next);
    },
  };

  try {
    const params = hash.match(route[0]).slice(1).map(decodeURIComponent);
    await route[1](ctx, ...params);
    if (changed && ctx.isCurrent()) window.scrollTo(0, history.state?.y ?? 0);
  } catch (err) {
    console.error(err);
    if (ctx.isCurrent()) renderError(err);
  }
}

/** Wie location.replace(), aber der Eintrag behält seine Position (location.replace legt einen neuen ohne an). */
function replaceRoute(next) {
  history.replaceState({ pos: history.state?.pos }, '', next);
  router();
}

function renderError(err) {
  const missing = err?.status === 404;
  document.title = `${missing ? 'Nicht gefunden' : 'Fehler'} · Lernfluss`;
  app.innerHTML = `
    <section class="page page-narrow">
      <div class="empty-state">
        <div class="empty-icon">${icon(missing ? 'search' : 'alert', 30)}</div>
        <h1 class="page-title">${missing ? 'Dieses Lernset gibt es nicht (mehr)' : 'Ups, da ist etwas schiefgelaufen'}</h1>
        <p>${missing ? 'Vielleicht wurde es gelöscht. In deiner Übersicht findest du alle vorhandenen Lernsets.' : esc(err?.message || String(err))}</p>
        <a class="btn btn-primary btn-lg" href="#/">Zur Übersicht</a>
      </div>
    </section>`;
}

function updateNav(hash) {
  for (const link of document.querySelectorAll('[data-nav]')) {
    link.classList.toggle('active', link.dataset.nav === 'home' && hash === '#/');
  }
}

// Scrollposition im aktuellen Eintrag merken (gedrosselt – der Browser begrenzt replaceState).
window.addEventListener(
  'scroll',
  () => {
    clearTimeout(scrollTimer);
    scrollTimer = setTimeout(() => {
      if (locationHash() === currentHash && !guardOpen) patchState({ y: Math.round(scrollY) });
    }, 150);
  },
  { passive: true },
);

// Vor einem Link-Klick sofort sichern – gleich gehört history.state zum neuen Eintrag.
document.addEventListener(
  'click',
  (e) => {
    if (!e.target.closest?.('a[href^="#"]') || locationHash() !== currentHash) return;
    clearTimeout(scrollTimer);
    patchState({ y: Math.round(scrollY) });
  },
  true,
);

// ---------- Hell / Dunkel ----------

const themeButton = document.getElementById('theme-toggle');
const prefersDark = matchMedia('(prefers-color-scheme: dark)');
const effectiveTheme = () => document.documentElement.dataset.theme || (prefersDark.matches ? 'dark' : 'light');

function updateThemeButton() {
  const dark = effectiveTheme() === 'dark';
  themeButton.innerHTML = icon(dark ? 'sun' : 'moon');
  themeButton.title = dark ? 'Helles Design' : 'Dunkles Design';
  themeButton.setAttribute('aria-label', themeButton.title);
}

themeButton.addEventListener('click', () => {
  const next = effectiveTheme() === 'dark' ? 'light' : 'dark';
  document.documentElement.dataset.theme = next;
  try {
    localStorage.setItem('lernfluss-theme', next);
  } catch {
    // Speicher nicht verfügbar – Auswahl gilt dann nur bis zum Neuladen.
  }
  updateThemeButton();
});
prefersDark.addEventListener('change', updateThemeButton);
updateThemeButton();

// Rücksprung auf einen Eintrag mit derselben Adresse: Ankunft gleich verbuchen (dort kommt kein hashchange).
window.addEventListener('popstate', () => {
  const sameFragment = locationHash() === shownHash; // dann kommt kein hashchange
  stampEntry();
  // Direkt auf einen anderen Eintrag mit derselben Adresse (z. B. über das Verlaufsmenü): Die Ansicht gehört jetzt zu ihm.
  if (sameFragment && ignoreHash === null && !guardOpen && locationHash() === currentHash) currentPos = history.state.pos;
  if (ignoreHash === null || !sameUrlReturn || history.state?.pos !== currentPos) return;
  ignoreHash = null;
  clearTimeout(ignoreTimer);
  if (pendingHash !== null) setCurrentHash(pendingHash);
  pendingHash = null;
});
window.addEventListener('hashchange', () => {
  // Landet ein hashchange genau auf dem angezeigten Eintrag (zwei schnelle Navigationen hin und zurück,
  // oder eine gleich nach dem Rücksprung von „Abbrechen“), gibt es nichts neu zu rendern.
  if (!guardOpen && ignoreHash === null && locationHash() === currentHash && history.state?.pos === currentPos) {
    if (pendingHash !== null) setCurrentHash(pendingHash);
    pendingHash = null;
    return;
  }
  router();
});
router();
