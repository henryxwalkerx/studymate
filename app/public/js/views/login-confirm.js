// Ziel des Anmeldelinks. Das Token steht im Fragment (#token=…): Es erreicht den Server nie,
// ein Link-Scanner, der die Seite abruft, verbraucht also nichts. Erst der Klick auf «Sign in»
// löst das Token ein. Danach lädt die Seite die App neu, damit überall der neue Stand gilt.
import { html, renderHtml } from '../html.js';

export const title = 'Sign in';

const MESSAGES = {
  noToken: 'This page only works with the sign-in link from your email.',
  invalid: 'This sign-in link has expired or was already used.',
  rateLimit: 'There were too many attempts. Wait a minute, then try again.',
  failed: "Signing in didn't work.",
};

/** @param {HTMLElement} root */
export function show(root) {
  const token = new URLSearchParams(location.hash.slice(1)).get('token') ?? '';
  const failedBefore = new URLSearchParams(location.search).get('error');
  // Token sofort aus Adresszeile und Verlauf entfernen
  if (location.hash || location.search) history.replaceState(history.state, '', '/login/confirm');

  renderHtml(root, html`
    <div class="page login-page">
      <div class="login-card">
        <h1 class="login-title" tabindex="-1">Sign in to StudyMate</h1>
        <p class="login-intro">You are about to sign in on this device.</p>
        <button class="btn btn-primary btn-lg login-submit" type="button" data-action="confirm"${token ? '' : html` disabled`}>
          Sign in
        </button>
        <div class="login-status" role="alert"></div>
      </div>
    </div>
  `);

  const button = /** @type {HTMLButtonElement} */ (root.querySelector('[data-action="confirm"]'));
  const status = /** @type {HTMLElement} */ (root.querySelector('.login-status'));

  /** @param {string} message */
  const showProblem = (message) => {
    renderHtml(status, html`
      <div class="status-box status-box-problem">
        <p>${message}</p>
        <a class="text-link" href="/login">Request a new link</a>
      </div>
    `);
  };

  if (!token) showProblem(failedBefore ? MESSAGES.invalid : MESSAGES.noToken);

  button.addEventListener('click', async () => {
    if (button.disabled) return;
    button.disabled = true;
    status.replaceChildren();
    try {
      const res = await fetch(
        `/api/auth/magic-link/verify?token=${encodeURIComponent(token)}&errorCallbackURL=${encodeURIComponent('/login/confirm')}`,
        { credentials: 'same-origin', cache: 'no-store' },
      );
      // Erfolg: 200 mit Session-Cookie. Fehler leitet Better Auth auf errorCallbackURL?error=… um.
      if (res.ok && !res.redirected) {
        location.assign('/');
        return;
      }
      const code = res.redirected ? new URL(res.url).searchParams.get('error') : null;
      if (res.status === 429) showProblem(MESSAGES.rateLimit);
      else if (code === 'INVALID_TOKEN' || code === 'EXPIRED_TOKEN') showProblem(MESSAGES.invalid);
      else showProblem(MESSAGES.failed);
    } catch {
      showProblem(MESSAGES.failed);
    }
  });
}
