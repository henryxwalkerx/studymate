// Ziel des Anmeldelinks. Das Token steht im Fragment (#token=…): Beim Abruf der Seite erreicht
// es den Server nicht, ein Link-Scanner verbraucht also nichts. Die Seite fragt zuerst, für
// welche Adresse der Link gilt, und zeigt sie an (ein untergeschobener Link fällt so auf).
// Erst der Klick auf «Sign in» löst das Token ein: per fetch mit eigenem Header (server.js lässt
// es sonst nicht durch) und mit Weiterleitung, damit das Session-Token nie im JavaScript landet.
// Danach lädt die App neu, damit überall der neue Stand gilt.
import { html, renderHtml } from '../html.js';
import { flashSessionNotice } from '../notice.js';
import { SESSION_EVENT, announceAuthChange, currentSession, loadSession, sessionReady } from '../session.js';

export const title = 'Sign in';

const MESSAGES = {
  invalid: 'This sign-in link has expired or was already used.',
  rateLimit: 'There were too many attempts. Wait a minute, then try again.',
  offline: "StudyMate can't be reached. Check your connection and try again.",
  failed: "Signing in didn't work. Try again.",
};

/** Nach dem Einlösen leitet Better Auth hierhin weiter (Erfolg) bzw. auf ?error=… (Fehler) */
const SIGNED_IN_URL = '/login/confirm?signed-in=1';

/**
 * Token des geöffneten Links, solange dieses Dokument lebt. Die Adresszeile wird sofort
 * bereinigt; zeichnet sich die Seite neu (Zurück, Änderung in einem anderen Tab), gilt der Link
 * trotzdem weiter.
 */
let pendingToken = '';

/**
 * Für welche Adresse gilt der Link? null: abgelaufen, schon benutzt oder unbekannt.
 * @param {string} token
 * @returns {Promise<string | null>}
 */
async function emailForLink(token) {
  const res = await fetch('/api/sign-in-link', {
    method: 'POST',
    credentials: 'same-origin',
    cache: 'no-store',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ token }),
  });
  if (!res.ok) throw new Error(`Status ${res.status}`);
  return (/** @type {{ email: string | null }} */ (await res.json())).email;
}

/**
 * Ist der Browser jetzt mit dieser Adresse angemeldet? (Nach einem Abbruch kann das Einlösen
 * trotzdem geklappt haben: Cookie gesetzt, Antwort verloren.)
 * @param {string} email
 */
async function signedInAs(email) {
  try {
    const session = await loadSession();
    return Boolean(session.user && !session.user.isGuest && session.user.email === email);
  } catch {
    return false;
  }
}

function finishSignIn() {
  pendingToken = '';
  announceAuthChange();
  flashSessionNotice();
  location.assign('/');
}

/** @param {HTMLElement} root */
export function show(root) {
  const fromLink = new URLSearchParams(location.hash.slice(1)).get('token');
  if (fromLink) pendingToken = fromLink;
  const token = pendingToken;
  const failedBefore = new URLSearchParams(location.search).get('error');
  // Token sofort aus der Adresszeile nehmen. Aus dem Verlauf des Browsers lässt sich eine einmal
  // geöffnete Adresse nicht löschen; das Token gilt aber nur einmal und höchstens 10 Minuten.
  if (location.hash || location.search) history.replaceState(history.state, '', '/login/confirm');

  renderHtml(root, html`
    <div class="page login-page">
      <div class="login-card">
        <h1 class="login-title" tabindex="-1">Sign in to StudyMate</h1>
        <div class="confirm-body"></div>
      </div>
    </div>
  `);
  const area = /** @type {HTMLElement} */ (root.querySelector('.confirm-body'));

  /**
   * Zeichnet den Teil unter der Überschrift. Lag der Fokus darin (z. B. auf einem Knopf, der
   * verschwindet), geht er auf das Element mit data-focus; dieses liest der Screenreader vor.
   * @param {import('../html.js').SafeHtml} content
   */
  const render = (content) => {
    const hadFocus = area.contains(document.activeElement);
    renderHtml(area, content);
    const target = area.querySelector('[data-focus]');
    if (hadFocus && target instanceof HTMLElement) target.focus();
  };

  /**
   * @param {string} message
   * @param {{ newLink?: boolean, retry?: () => void }} [options]
   */
  const showProblem = (message, { newLink = true, retry } = {}) => {
    render(html`
      <div class="status-box status-box-problem" role="alert" tabindex="-1" data-focus>
        <p>${message}</p>
        ${retry ? html`<button class="btn btn-secondary confirm-retry" type="button" data-action="retry">Try again</button>` : ''}
        ${newLink ? html`<a class="text-link" href="/login">Request a new link</a>` : ''}
      </div>
    `);
    if (retry) area.querySelector('[data-action="retry"]')?.addEventListener('click', retry);
  };

  /** Seite ohne Token: Hinweis passend zum Status (kommt der Status später, wird neu gezeichnet) */
  const renderWithoutToken = (/** @type {import('../session.js').SessionInfo | null} */ session) => {
    if (!root.contains(area)) return;
    if (failedBefore) {
      showProblem(MESSAGES.invalid);
    } else if (session?.user && !session.user.isGuest) {
      render(html`
        <p class="login-intro">You're already signed in as <span class="break-anywhere">${session.user.email}</span>.</p>
        <a class="btn btn-primary btn-lg login-submit" href="/">Go to the start page</a>
      `);
    } else {
      render(html`
        <div class="status-box status-box-problem" role="alert">
          <p>${session?.mailDelivery === 'email'
            ? 'This page only works with the sign-in link from your email.'
            : "This page only works with a sign-in link. In this development build, the link appears in the terminal where StudyMate is running."}</p>
          <a class="text-link" href="/login">Request a sign-in link</a>
        </div>
      `);
    }
  };

  /**
   * Hinweis unter der Adresse: Gast-Daten gehen mit, oder es wird das Konto gewechselt.
   * @param {string} email
   * @param {import('../session.js').SessionInfo | null} session
   */
  const noteFor = (email, session) => {
    const user = session?.user;
    if (user?.isGuest) {
      return html`<p class="login-intro">What you saved as a guest is added to this account. If both have a test date
        for the same module, the account's date stays.</p>`;
    }
    if (user && user.email !== email) {
      return html`<p class="login-intro">You're currently signed in as <span class="break-anywhere">${user.email}</span>.
        Signing in switches to the account above.</p>`;
    }
    return html``;
  };

  /** Adresse der Bereit-Ansicht (für ein späteres Nachführen des Hinweises) */
  let readyEmail = '';

  /**
   * @param {string} email
   * @param {import('../session.js').SessionInfo | null} session
   */
  const showReady = (email, session) => {
    readyEmail = email;
    render(html`
      <p class="login-intro" tabindex="-1" data-focus>You're about to sign in as <strong class="break-anywhere">${email}</strong> on this device.</p>
      <div class="confirm-note">${noteFor(email, session)}</div>
      <button class="btn btn-primary btn-lg login-submit" type="button" data-action="confirm">Sign in</button>
      <div class="login-status" role="alert"></div>
    `);
    const button = /** @type {HTMLButtonElement} */ (area.querySelector('[data-action="confirm"]'));
    const status = /** @type {HTMLElement} */ (area.querySelector('.login-status'));

    button.addEventListener('click', async () => {
      if (button.getAttribute('aria-disabled') === 'true') return;
      // aria-disabled statt disabled: Der Fokus bleibt auf dem Knopf
      button.setAttribute('aria-disabled', 'true');
      button.textContent = 'Signing in…';
      status.replaceChildren();
      /** @param {string} message */
      const retryable = (message) => {
        button.removeAttribute('aria-disabled');
        button.textContent = 'Sign in';
        renderHtml(status, html`<div class="status-box status-box-problem"><p>${message}</p></div>`);
      };
      try {
        const params = new URLSearchParams({ token, callbackURL: SIGNED_IN_URL, errorCallbackURL: '/login/confirm' });
        const res = await fetch(`/api/auth/magic-link/verify?${params}`, {
          credentials: 'same-origin',
          cache: 'no-store',
          headers: { 'X-StudyMate-Confirm': '1' },
        });
        const landed = res.redirected ? new URL(res.url) : null;
        if (res.ok && landed?.pathname === '/login/confirm' && landed.searchParams.get('signed-in') === '1') {
          finishSignIn();
          return;
        }
        const code = landed?.searchParams.get('error');
        // «Schon benutzt» kann auch heissen: Der erste Versuch hat geklappt, nur die Antwort fehlte
        if (res.status === 429) retryable(MESSAGES.rateLimit);
        else if (await signedInAs(email)) finishSignIn();
        else if (code === 'INVALID_TOKEN' || code === 'EXPIRED_TOKEN') showProblem(MESSAGES.invalid);
        else retryable(MESSAGES.failed);
      } catch {
        // Netz weg: Vielleicht hat das Einlösen geklappt und nur die Antwort fehlt; sonst gilt das
        // Token noch, und ein zweiter Versuch genügt
        if (await signedInAs(email)) finishSignIn();
        else retryable(MESSAGES.offline);
      }
    });
  };

  const check = async () => {
    readyEmail = '';
    render(html`<p class="login-intro" tabindex="-1" data-focus>Checking your sign-in link…</p>`);
    try {
      const [email, session] = await Promise.all([emailForLink(token), sessionReady()]);
      if (!root.contains(area)) return;
      if (email) showReady(email, session);
      else showProblem(MESSAGES.invalid);
    } catch {
      if (root.contains(area)) showProblem(MESSAGES.offline, { newLink: false, retry: () => void check() });
    }
  };

  // Kommt der Status erst später (Fehler beim Start) oder ändert er sich in einem anderen Tab,
  // nur den Hinweis nachführen; Fokus und Knopf bleiben, wie sie sind
  const onSession = () => {
    if (!token) renderWithoutToken(currentSession());
    else if (readyEmail) {
      const note = area.querySelector('.confirm-note');
      if (note instanceof HTMLElement) renderHtml(note, noteFor(readyEmail, currentSession()));
    }
  };
  document.addEventListener(SESSION_EVENT, onSession);

  if (token) void check();
  else void sessionReady().then(renderWithoutToken);
  return () => document.removeEventListener(SESSION_EVENT, onSession);
}
