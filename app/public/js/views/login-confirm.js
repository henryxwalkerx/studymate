// Ziel des Anmeldelinks. Das Token steht im Fragment (#token=…): Beim Abruf der Seite erreicht
// es den Server nicht, ein Link-Scanner verbraucht also nichts. Die Seite fragt zuerst, für
// welche Adresse der Link gilt, und zeigt sie an (ein untergeschobener Link fällt so auf).
// Erst der Klick auf «Sign in» löst das Token ein: per fetch mit eigenem Header (server.js lässt
// es sonst nicht durch) und mit Weiterleitung, damit das Session-Token nie im JavaScript landet.
// Danach lädt die App neu, damit überall der neue Stand gilt.
import { html, renderHtml } from '../html.js';
import { flashNotice } from '../notice.js';
import { announceAuthChange, sessionReady } from '../session.js';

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

/** @param {HTMLElement} root */
export function show(root) {
  const token = new URLSearchParams(location.hash.slice(1)).get('token') ?? '';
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
   * verschwindet), geht er auf das Element mit data-focus.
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

  if (!token) {
    void sessionReady().then((session) => {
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
    });
    return;
  }

  /** @param {string} email */
  const showReady = (email, /** @type {import('../session.js').SessionInfo | null} */ session) => {
    const user = session?.user;
    let note = html``;
    if (user?.isGuest) note = html`<p class="login-intro">What you saved as a guest moves to this account.</p>`;
    else if (user && user.email !== email) {
      note = html`<p class="login-intro">You're currently signed in as <span class="break-anywhere">${user.email}</span>.
        Signing in switches to the account above.</p>`;
    }
    render(html`
      <p class="login-intro">You're about to sign in as <strong class="break-anywhere">${email}</strong> on this device.</p>
      ${note}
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
          announceAuthChange();
          flashNotice(`Signed in as ${email}.`);
          location.assign('/');
          return;
        }
        const code = landed?.searchParams.get('error');
        if (res.status === 429) retryable(MESSAGES.rateLimit);
        else if (code === 'INVALID_TOKEN' || code === 'EXPIRED_TOKEN') showProblem(MESSAGES.invalid);
        else retryable(MESSAGES.failed);
      } catch {
        // Netz weg: Das Token gilt noch, also einfach nochmals versuchen
        retryable(MESSAGES.offline);
      }
    });
  };

  const check = async () => {
    render(html`<p class="login-intro" role="status">Checking your sign-in link…</p>`);
    try {
      const [email, session] = await Promise.all([emailForLink(token), sessionReady()]);
      if (!root.contains(area)) return;
      if (email) showReady(email, session);
      else showProblem(MESSAGES.invalid);
    } catch {
      if (root.contains(area)) showProblem(MESSAGES.offline, { newLink: false, retry: () => void check() });
    }
  };
  void check();
}
