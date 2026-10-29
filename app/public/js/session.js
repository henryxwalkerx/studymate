// Anmeldestatus im Browser und Konto-Bereich der Kopfzeile.
// Der Server sagt über /api/session, wer angemeldet ist (Konto, Gast oder niemand) und wie
// Anmeldelinks ankommen (in der Entwicklung im Terminal statt per Mail).
// Bis der Status da ist, bleibt der Konto-Bereich leer: Er behauptet nie «Sign in», solange
// StudyMate es nicht weiss. Scheitert das erste Laden, folgen weitere Versuche. Andere Tabs
// erfahren An- und Abmelden über einen BroadcastChannel; zusätzlich lädt der Status neu, sobald
// der Tab wieder sichtbar oder das Netz wieder da ist.
import { html, renderHtml } from './html.js';
import { clearNotice, flashSessionNotice, showNotice } from './notice.js';

/**
 * @typedef {object} SessionInfo
 * @property {{ isGuest: boolean, email: string | null } | null} user
 * @property {'terminal' | 'email'} mailDelivery
 */

/** @type {SessionInfo | null} */
let current = null;
/** Status mindestens einmal geladen (sonst ist «niemand angemeldet» nur eine Vermutung) */
let known = false;
/** @type {Promise<void> | null} */
let firstLoad = null;
const channel = typeof BroadcastChannel === 'function' ? new BroadcastChannel('studymate-auth') : null;
/** Weitere Versuche, wenn der Status beim Start nicht geladen werden kann */
const RETRY_DELAYS_MS = [2_000, 5_000, 15_000, 30_000];
/** Ereignis an document, sobald sich der bekannte Status ändert (Seiten, die darauf warten) */
export const SESSION_EVENT = 'studymate:session';

/** @returns {Promise<SessionInfo>} */
export async function loadSession() {
  const res = await fetch('/api/session', { cache: 'no-store', credentials: 'same-origin' });
  if (!res.ok) throw new Error(`Anmeldestatus nicht lesbar (${res.status})`);
  current = /** @type {SessionInfo} */ (await res.json());
  known = true;
  return current;
}

/** Zuletzt geladener Status (oder null, solange er lädt oder nicht geladen werden konnte) */
export function currentSession() {
  return known ? current : null;
}

/**
 * Wartet, bis der Status nach dem Start einmal geladen wurde, und gibt den jetzigen Stand
 * zurück, nicht den vom Start: Andere Tabs können ihn inzwischen geändert haben.
 * @returns {Promise<SessionInfo | null>} null, wenn er nicht geladen werden konnte
 */
export async function sessionReady() {
  await firstLoad;
  return currentSession();
}

/**
 * Satz für die Meldung unter der Kopfzeile.
 * @param {SessionInfo | null} session
 */
export function describeSession(session) {
  const user = session?.user;
  if (!user) return "You're signed out.";
  return user.isGuest ? "You're using StudyMate as a guest." : `Signed in as ${user.email}.`;
}

/** @param {SessionInfo | null} session */
const identity = (session) => (session?.user ? (session.user.isGuest ? 'guest' : `user:${session.user.email}`) : 'none');

/**
 * Text für einen gescheiterten Versuch, als Gast weiterzumachen (Fehler aus continueAsGuest).
 * @param {unknown} error
 */
export function guestErrorText(error) {
  const status = /** @type {{ status?: number }} */ (error)?.status;
  if (status === 429) return 'There are too many sign-in requests right now. Wait a minute, then try again.';
  return status ? 'Something went wrong. Try again.' : "StudyMate can't be reached. Check your connection and try again.";
}

/** Sagt den anderen Tabs, dass sich die Anmeldung geändert hat. */
export function announceAuthChange() {
  channel?.postMessage('changed');
}

/**
 * Schickt eine POST-Anfrage an die Anmeldung (Better Auth verlangt JSON).
 * @param {string} path z. B. /api/auth/sign-out
 * @param {unknown} [body]
 */
export function postAuth(path, body = {}) {
  return fetch(path, {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}

/** Zeichnet den Konto-Bereich der Kopfzeile neu. */
export function renderAccount() {
  const slot = document.getElementById('account');
  if (!slot) return;
  const session = currentSession();
  if (!session) {
    slot.replaceChildren();
    return;
  }
  const user = session.user;
  if (user && !user.isGuest) {
    renderHtml(slot, html`
      <span class="account-email" title="${user.email}">${user.email}</span>
      <button class="btn btn-secondary" type="button" data-action="sign-out">Sign out</button>
    `);
  } else {
    renderHtml(slot, html`
      ${user?.isGuest ? html`<span class="chip account-guest">Guest</span>` : ''}
      <a class="btn btn-secondary topbar-signin" href="/login"${location.pathname === '/login' ? html` aria-current="page"` : ''}>Sign in</a>
    `);
  }
}

/**
 * Macht den Browser zum Gast, falls noch niemand angemeldet ist. Der Status wird dafür frisch
 * gefragt: Ein veralteter Tab macht kein Konto zum Gast (der Server lehnt das ebenfalls ab).
 * Wirft bei Netz- oder Serverfehlern; error.status ist dann der HTTP-Status (429: Limit).
 * @returns {Promise<SessionInfo>}
 */
export async function continueAsGuest() {
  let session = await loadSession();
  if (!session.user) {
    const res = await postAuth('/api/auth/sign-in/anonymous');
    // ALREADY_SIGNED_IN: Inzwischen hat sich in einem anderen Tab jemand angemeldet
    if (!res.ok && (await res.json().catch(() => ({})))?.code !== 'ALREADY_SIGNED_IN') {
      throw Object.assign(new Error(`Gast anlegen: Status ${res.status}`), { status: res.status });
    }
    session = await loadSession();
    announceAuthChange();
  }
  renderAccount();
  return session;
}

/**
 * Richtet den Konto-Bereich ein: Status laden, «Sign out», Abgleich mit anderen Tabs.
 * @param {{ onIdentityChange: () => void }} options Seite neu zeichnen, wenn jemand anderes angemeldet ist
 * @returns {Promise<void>} erfüllt, sobald der erste Versuch fertig ist
 */
export function setupAccount({ onIdentityChange }) {
  const slot = document.getElementById('account');

  // Abmelden: Erfolg lädt die App neu (dann bleibt nichts Privates stehen), ein Fehler wird gemeldet
  slot?.addEventListener('click', async (event) => {
    const button = event.target instanceof Element ? event.target.closest('[data-action="sign-out"]') : null;
    if (!(button instanceof HTMLButtonElement) || button.getAttribute('aria-disabled') === 'true') return;
    // aria-disabled statt disabled: Der Fokus bleibt auf dem Knopf
    button.setAttribute('aria-disabled', 'true');
    button.textContent = 'Signing out…';
    clearNotice();
    try {
      const res = await postAuth('/api/auth/sign-out');
      if (!res.ok) throw new Error(`Status ${res.status}`);
      announceAuthChange();
      flashSessionNotice();
      location.assign('/');
    } catch {
      button.removeAttribute('aria-disabled');
      button.textContent = 'Sign out';
      showNotice("Signing out didn't work. Check your connection and try again.", 'problem');
    }
  });

  let started = false;
  /** @type {Promise<void> | null} */
  let inFlight = null;

  /** Kopfzeile neu; lag der Fokus darin (z. B. auf «Sign out»), geht er auf das neue Bedienelement */
  const redrawAccount = () => {
    const hadFocus = Boolean(slot?.contains(document.activeElement));
    renderAccount();
    const target = slot?.querySelector('a, button');
    if (hadFocus && target instanceof HTMLElement) target.focus();
  };

  /**
   * Status neu laden. Nur wenn sich die Person geändert hat: Kopfzeile, Seite und Meldung neu.
   * War der Status bisher unbekannt (Fehler beim Start), nur die Kopfzeile: Die Seite ist schon da,
   * Eingaben und Bestätigungen darauf bleiben; Seiten, die auf den Status warten, hören auf
   * SESSION_EVENT. Gleichzeitige Anlässe (online und sichtbar) teilen sich einen Abruf.
   */
  const refresh = () => {
    if (!started) return Promise.resolve();
    inFlight ??= (async () => {
      const before = known ? identity(current) : null;
      try {
        await loadSession();
      } catch {
        return;
      }
      if (identity(current) === before) return;
      redrawAccount();
      document.dispatchEvent(new CustomEvent(SESSION_EVENT));
      if (before === null) return;
      onIdentityChange();
      showNotice(describeSession(current));
    })().finally(() => {
      inFlight = null;
    });
    return inFlight;
  };
  channel?.addEventListener('message', () => void refresh());
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') void refresh();
  });
  // Zurück aus dem Cache des Browsers (bfcache): Stand kann veraltet sein
  window.addEventListener('pageshow', (event) => {
    if (event.persisted) void refresh();
  });
  window.addEventListener('online', () => void refresh());

  /** @param {number} attempt */
  const retryLater = (attempt) => {
    if (known || attempt >= RETRY_DELAYS_MS.length) return;
    setTimeout(async () => {
      await refresh();
      retryLater(attempt + 1);
    }, RETRY_DELAYS_MS[attempt]);
  };

  firstLoad = loadSession()
    .catch(() => retryLater(0))
    .then(() => {
      started = true;
      renderAccount();
    });
  return firstLoad;
}
