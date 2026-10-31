// Anmeldestatus im Browser und Konto-Bereich der Kopfzeile.
// Der Server sagt über /api/session, wer angemeldet ist (Konto, Gast oder niemand) und wie
// Anmeldelinks ankommen (in der Entwicklung im Terminal statt per Mail).
// Bis der Status da ist, bleibt der Konto-Bereich leer: Er behauptet nie «Sign in», solange
// StudyMate es nicht weiss. Scheitert das erste Laden, folgen weitere Versuche. Andere Tabs
// erfahren An- und Abmelden über einen BroadcastChannel; zusätzlich lädt der Status neu, sobald
// der Tab wieder sichtbar oder das Netz wieder da ist.
// Der Status ist auf allen Breiten sichtbar: Gäste sehen «Guest», Konten ihr Kürzel und, wo Platz
// ist, die Adresse. Beide Knöpfe klappen einen kleinen Bereich auf (Disclosure, kein Menü): volle
// Adresse bzw. für Gäste eine Erklärung, «Sign in» und «Leave guest mode» mit Bestätigung.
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
/** Aufklappbarer Bereich unter «Guest» bzw. dem Kürzel */
const PANEL_ID = 'account-panel';
const LEAVE_LABEL = 'Delete and leave';
const DELETE_ACCOUNT_LABEL = 'Delete my account';
/** Auskunft: alles, was StudyMate speichert, als JSON (Download, am Router vorbei) */
const EXPORT_LINK = html`<a class="text-link" href="/api/account/export" download>Download my data</a>`;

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

/**
 * Kürzel für die Kopfzeile: Anfangsbuchstaben von Vor- und Nachname (Schuladressen haben die
 * Form vorname.nachname@…), bei nur einem Teil dessen erster Buchstabe.
 * @param {string} email
 */
function initialsOf(email) {
  const parts = email.split('@')[0].split('.').filter(Boolean);
  const first = parts[0]?.[0] ?? '';
  const last = parts.length > 1 ? parts[parts.length - 1][0] : '';
  return (first + last).toUpperCase();
}

/** Zeichnet den Konto-Bereich der Kopfzeile neu (aufklappbarer Bereich zu). */
export function renderAccount() {
  const slot = document.getElementById('account');
  if (!slot) return;
  const session = currentSession();
  if (!session) {
    slot.replaceChildren();
    return;
  }
  const user = session.user;
  const current = location.pathname === '/login' ? html` aria-current="page"` : '';
  const signIn = html`<a class="btn btn-secondary topbar-signin" href="/login"${current}>Sign in</a>`;
  if (!user) {
    renderHtml(slot, signIn);
    return;
  }

  if (!user.isGuest) {
    const email = user.email ?? '';
    // Lange Adressen im Bereich lieber nach dem @ umbrechen als mitten in der Domain
    const at = email.lastIndexOf('@');
    const breakable = at > 0 ? html`${email.slice(0, at)}@<wbr>${email.slice(at + 1)}` : html`${email}`;
    renderHtml(slot, html`
      <div class="account-menu">
        <button class="btn account-toggle account-toggle-user" type="button" aria-expanded="false"
          aria-controls="${PANEL_ID}" data-action="account-toggle">
          <span class="account-avatar">${initialsOf(email)}</span><span class="account-email"><span
            class="visually-hidden"> signed in as </span>${email}</span>
          <span class="account-chevron" aria-hidden="true"></span>
        </button>
        <div class="account-panel" id="${PANEL_ID}" hidden>
          <div data-view="info">
            <p>Signed in as <strong>${breakable}</strong>.</p>
            <p>Your modules, test dates and practice progress are saved in this account.</p>
            <div class="account-panel-actions">
              ${EXPORT_LINK}
              <a class="text-link" href="/privacy">Privacy</a>
              <button class="btn btn-secondary" type="button" data-action="delete-account">Delete my account</button>
            </div>
          </div>
          <div data-view="confirm" hidden>
            <p id="delete-account-text" tabindex="-1"><strong>Delete your account?</strong> This permanently deletes your
              account, modules, test dates, practice progress, worksheets and reports. You can download your data first.</p>
            <div class="account-panel-actions">
              <button class="btn btn-danger" type="button" data-action="confirm-delete-account"
                aria-describedby="delete-account-text delete-account-error">${DELETE_ACCOUNT_LABEL}</button>
              <button class="btn btn-secondary" type="button" data-action="cancel-delete-account">Cancel</button>
            </div>
            <p class="account-panel-error" id="delete-account-error"></p>
          </div>
        </div>
      </div>
      <button class="btn btn-secondary" type="button" data-action="sign-out">Sign out</button>
    `);
    return;
  }

  // Gast: Erklärung, «Sign in» und «Leave guest mode»; Bestätigung im selben Bereich. Ein Fehler
  // beim Verlassen steht auch im Bereich (#leave-guest-error): Auf dem Handy liegt er über der
  // Meldung unter der Kopfzeile. Keine zweite Live-Region, angesagt wird die Meldung (showNotice).
  renderHtml(slot, html`
    <div class="account-menu">
      <button class="btn account-toggle" type="button" aria-expanded="false" aria-controls="${PANEL_ID}"
        data-action="account-toggle">Guest<span class="account-chevron" aria-hidden="true"></span></button>
      <div class="account-panel" id="${PANEL_ID}" hidden>
        <div data-view="info">
          <p>You're using StudyMate as a guest. What you save is only available in this browser, as long as
            you open StudyMate at least once a week. If you sign in here, it's added to your account.</p>
          <div class="account-panel-actions">
            <a class="btn btn-primary" href="/login"${current}>Sign in</a>
            <button class="btn btn-secondary" type="button" data-action="leave-guest">Leave guest mode</button>
            ${EXPORT_LINK}
            <a class="text-link" href="/privacy">Privacy</a>
          </div>
        </div>
        <div data-view="confirm" hidden>
          <p id="leave-guest-text" tabindex="-1"><strong>Leave guest mode?</strong> This permanently deletes your
            modules, test dates and practice progress in this browser.</p>
          <div class="account-panel-actions">
            <button class="btn btn-danger" type="button" data-action="confirm-leave"
              aria-describedby="leave-guest-text leave-guest-error">${LEAVE_LABEL}</button>
            <button class="btn btn-secondary" type="button" data-action="cancel-leave">Cancel</button>
          </div>
          <p class="account-panel-error" id="leave-guest-error"></p>
        </div>
      </div>
    </div>
    ${signIn}
  `);
}

/**
 * Teile des aufklappbaren Bereichs im Konto-Bereich (null ohne Session).
 * @param {Element | null} slot
 */
function panelParts(slot) {
  const menu = slot?.querySelector('.account-menu');
  const toggle = menu?.querySelector('[data-action="account-toggle"]');
  const panel = menu?.querySelector(`#${PANEL_ID}`);
  if (!(menu instanceof HTMLElement && toggle instanceof HTMLButtonElement && panel instanceof HTMLElement)) return null;
  return { menu, toggle, panel };
}

/**
 * Zeigt im Bereich eine der Ansichten (Erklärung oder Bestätigung). Zuerst die neue zeigen und den
 * Fokus setzen, dann die alte verbergen: Sonst fiele der Fokus kurz auf die Seite zurück.
 * @param {HTMLElement} panel
 * @param {'info' | 'confirm'} name
 * @param {HTMLElement | null} [focusTarget]
 */
function showView(panel, name, focusTarget = null) {
  /** @type {HTMLElement[]} */
  const views = [];
  for (const view of panel.querySelectorAll('[data-view]')) if (view instanceof HTMLElement) views.push(view);
  for (const view of views) if (view.dataset.view === name) view.hidden = false;
  focusTarget?.focus();
  for (const view of views) if (view.dataset.view !== name) view.hidden = true;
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

/** Eine noch nicht gesendete Antwort gehört zur bisherigen Person: beim Abmelden und Löschen weg */
function forgetPendingAnswer() {
  try {
    localStorage.removeItem('studymate-pending-answer');
  } catch {
    // gesperrte Website-Daten: nichts gespeichert
  }
}

/**
 * Abmelden: Erfolg lädt die App neu (dann bleibt nichts Privates stehen), ein Fehler wird gemeldet.
 * @param {HTMLButtonElement} button
 */
async function signOut(button) {
  if (button.getAttribute('aria-disabled') === 'true') return;
  // Breite festhalten: «Signing out…» bricht im Knopf um, statt die Kopfzeile auf schmalen Handys
  // zweizeilig zu machen. aria-disabled statt disabled: Der Fokus bleibt auf dem Knopf
  button.style.width = `${button.getBoundingClientRect().width}px`;
  button.setAttribute('aria-disabled', 'true');
  button.textContent = 'Signing out…';
  clearNotice();
  try {
    const res = await postAuth('/api/auth/sign-out');
    if (!res.ok) throw new Error(`Status ${res.status}`);
    forgetPendingAnswer();
    announceAuthChange();
    flashSessionNotice();
    location.assign('/');
  } catch {
    button.removeAttribute('aria-disabled');
    button.style.removeProperty('width');
    button.textContent = 'Sign out';
    showNotice("Signing out didn't work. Check your connection and try again.", 'problem');
  }
}

/**
 * Gastmodus verlassen: Better Auth löscht den Gast samt Sessions, seine Module, Prüfungsdaten und
 * Übungsstände verschwinden über die Fremdschlüssel. Erfolg lädt die App neu wie beim Abmelden;
 * ein Fehler wird gemeldet, der Knopf bleibt bedienbar und behält den Fokus.
 * @param {HTMLButtonElement} button
 * @param {() => Promise<void>} refresh Status neu laden
 */
async function leaveGuestMode(button, refresh) {
  if (button.getAttribute('aria-disabled') === 'true') return;
  const inlineError = document.getElementById('leave-guest-error');
  button.setAttribute('aria-disabled', 'true');
  button.textContent = 'Deleting…';
  if (inlineError) inlineError.textContent = '';
  clearNotice();
  let problem = "Leaving guest mode didn't work. Check your connection and try again.";
  try {
    const res = await postAuth('/api/auth/delete-anonymous-user');
    if (res.ok) {
      forgetPendingAnswer();
      announceAuthChange();
      flashSessionNotice();
      location.assign('/');
      return;
    }
    // Antwort mit Fehler: Gibt es den Gast nicht mehr (z. B. abgelaufen), zeigt der neu geladene
    // Status das an und ersetzt diese Meldung
    problem = "Leaving guest mode didn't work. Try again.";
    void refresh();
  } catch {
    // Netz weg: Meldung wie oben
  }
  button.removeAttribute('aria-disabled');
  button.textContent = LEAVE_LABEL;
  if (inlineError?.isConnected) inlineError.textContent = problem;
  showNotice(problem, 'problem');
}

/**
 * «Delete my account»: Der Server meldet ab und löscht das Konto mit allem, was daran hängt.
 * Erfolg lädt die App neu (mit der Meldung «… deleted»); ein Fehler wird gemeldet, der Knopf
 * bleibt bedienbar und behält den Fokus.
 * @param {HTMLButtonElement} button
 * @param {() => Promise<void>} refresh Status neu laden
 */
async function deleteAccount(button, refresh) {
  if (button.getAttribute('aria-disabled') === 'true') return;
  const inlineError = document.getElementById('delete-account-error');
  button.setAttribute('aria-disabled', 'true');
  button.textContent = 'Deleting…';
  if (inlineError) inlineError.textContent = '';
  clearNotice();
  let problem = "Deleting your account didn't work. Check your connection and try again.";
  try {
    const res = await fetch('/api/account/delete', {
      method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ confirm: true }),
    });
    if (res.ok) {
      forgetPendingAnswer();
      announceAuthChange();
      flashSessionNotice('deleted');
      location.assign('/');
      return;
    }
    problem = res.status === 401 ? 'Your session has ended. Sign in again to delete your account.' : "Deleting your account didn't work. Try again.";
    void refresh();
  } catch {
    // Netz weg: Meldung wie oben
  }
  button.removeAttribute('aria-disabled');
  button.textContent = DELETE_ACCOUNT_LABEL;
  if (inlineError?.isConnected) inlineError.textContent = problem;
  showNotice(problem, 'problem');
}

/**
 * Bedienung im Konto-Bereich: Abmelden, Bereich auf- und zuklappen, «Leave guest mode» mit
 * Bestätigung. Zu geht der Bereich mit dem Knopf, mit Escape (Fokus zurück auf den Knopf), mit
 * einem Klick daneben, wenn der Fokus ihn verlässt (sonst verdeckt er die Seite) und bei Zurück/Vor.
 * @param {HTMLElement} slot
 * @param {() => Promise<void>} refresh Status neu laden
 */
function setupAccountControls(slot, refresh) {
  const isOpen = () => panelParts(slot)?.toggle.getAttribute('aria-expanded') === 'true';

  /**
   * @param {boolean} open zu heisst auch: beim nächsten Öffnen wieder die Erklärung
   * @param {{ focusToggle?: boolean }} [options] Fokus zurück auf den Knopf (vor dem Verbergen)
   */
  const setOpen = (open, { focusToggle = false } = {}) => {
    const parts = panelParts(slot);
    if (!parts) return;
    parts.toggle.setAttribute('aria-expanded', String(open));
    if (focusToggle) parts.toggle.focus();
    parts.panel.hidden = !open;
    if (!open) showView(parts.panel, 'info');
  };

  slot.addEventListener('click', (event) => {
    const target = event.target instanceof Element ? event.target : null;
    // «Sign in» im Bereich: zuklappen, den Seitenwechsel übernimmt der Router
    if (target?.closest(`#${PANEL_ID} a[href]`)) {
      setOpen(false);
      return;
    }
    const control = target?.closest('[data-action]');
    if (!(control instanceof HTMLButtonElement)) return;
    const panel = panelParts(slot)?.panel;
    /** @param {string} selector */
    const inPanel = (selector) => {
      const found = panel?.querySelector(selector);
      return found instanceof HTMLElement ? found : null;
    };
    switch (control.dataset.action) {
      case 'account-toggle':
        setOpen(!isOpen());
        break;
      case 'leave-guest': {
        // Bestätigung: Fokus auf den Satz, der sagt, was gelöscht wird; ein alter Fehler gilt nicht mehr
        const inlineError = inPanel('#leave-guest-error');
        if (inlineError) inlineError.textContent = '';
        if (panel) showView(panel, 'confirm', inPanel('#leave-guest-text'));
        break;
      }
      case 'cancel-leave':
        if (panel) showView(panel, 'info', inPanel('[data-action="leave-guest"]'));
        break;
      case 'confirm-leave':
        void leaveGuestMode(control, refresh);
        break;
      case 'delete-account': {
        const inlineError = inPanel('#delete-account-error');
        if (inlineError) inlineError.textContent = '';
        if (panel) showView(panel, 'confirm', inPanel('#delete-account-text'));
        break;
      }
      case 'cancel-delete-account':
        if (panel) showView(panel, 'info', inPanel('[data-action="delete-account"]'));
        break;
      case 'confirm-delete-account':
        void deleteAccount(control, refresh);
        break;
      case 'sign-out':
        void signOut(control);
        break;
    }
  });

  document.addEventListener('click', (event) => {
    const parts = panelParts(slot);
    if (!parts || !isOpen() || (event.target instanceof Node && parts.menu.contains(event.target))) return;
    setOpen(false);
  });

  document.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape' || !isOpen()) return;
    const active = document.activeElement;
    const focusInside = !active || active === document.body || Boolean(panelParts(slot)?.menu.contains(active));
    setOpen(false, { focusToggle: focusInside });
  });

  // Fokus geht woandershin (Tab weiter): zu. Ohne neues Ziel (z. B. Klick auf Text im Bereich)
  // bleibt er offen; einen Klick daneben schliesst der Handler oben
  slot.addEventListener('focusout', (event) => {
    const parts = panelParts(slot);
    const next = event.relatedTarget;
    if (!parts || !isOpen() || !(next instanceof Node) || parts.menu.contains(next)) return;
    setOpen(false);
  });

  window.addEventListener('popstate', () => setOpen(false));
}

/**
 * Richtet den Konto-Bereich ein: Status laden, Bedienung, Abgleich mit anderen Tabs.
 * @param {{ onIdentityChange: () => void }} options Seite neu zeichnen, wenn jemand anderes angemeldet ist
 * @returns {Promise<void>} erfüllt, sobald der erste Versuch fertig ist
 */
export function setupAccount({ onIdentityChange }) {
  const slot = document.getElementById('account');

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
  if (slot) setupAccountControls(slot, refresh);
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
