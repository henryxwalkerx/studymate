// Ziel des Links zum Zurücksetzen des Passworts. Das Token steht im Fragment (#token=…): Beim
// Abruf der Seite erreicht es den Server nicht, ein Link-Scanner verbraucht also nichts. Die
// Adresszeile wird sofort bereinigt. Erst «Save new password» löst das Token ein. Danach sind
// alle Sessions des Kontos beendet (auch in diesem Browser); angemeldet wird nicht automatisch.
import { PASSWORD_MIN, passwordProblem } from '../../../shared/email.js';
import { html, renderHtml } from '../html.js';
import { SESSION_EVENT, announceAuthChange, currentSession, postAuth, sessionReady } from '../session.js';

export const title = 'Choose a new password';

const MESSAGES = {
  invalid: 'This link has expired or was already used. Request a new one.',
  rateLimit: 'There are too many requests right now. Wait a minute, then try again.',
  offline: "StudyMate can't be reached. Check your connection and try again.",
  unknown: 'Something went wrong. Try again.',
};

/**
 * Token des geöffneten Links, solange dieses Dokument lebt. Zeichnet sich die Seite neu (Zurück,
 * Änderung in einem anderen Tab), gilt der Link trotzdem weiter.
 */
let pendingToken = '';

/** @param {HTMLElement} root */
export function show(root) {
  const fromLink = new URLSearchParams(location.hash.slice(1)).get('token');
  if (fromLink) pendingToken = fromLink;
  const token = pendingToken;
  // Token sofort aus der Adresszeile nehmen (es gilt nur einmal und höchstens 30 Minuten)
  if (location.hash || location.search) history.replaceState(history.state, '', '/login/reset');

  renderHtml(root, html`
    <div class="page login-page">
      <div class="login-card">
        <h1 class="login-title" tabindex="-1">Choose a new password</h1>
        <div class="reset-body"></div>
      </div>
    </div>
  `);
  const area = /** @type {HTMLElement} */ (root.querySelector('.reset-body'));

  /**
   * Zeichnet den Teil unter der Überschrift. Lag der Fokus darin, geht er auf das Element mit
   * data-focus; dieses liest der Screenreader vor.
   * @param {import('../html.js').SafeHtml} content
   */
  const render = (content) => {
    const hadFocus = area.contains(document.activeElement);
    renderHtml(area, content);
    const target = area.querySelector('[data-focus]');
    if (hadFocus && target instanceof HTMLElement) target.focus();
  };

  /** @param {string} message */
  const showInvalid = (message) => {
    render(html`
      <div class="status-box status-box-problem" role="alert" tabindex="-1" data-focus>
        <p>${message}</p>
        <a class="text-link" href="/login/forgot">Request a new link</a>
      </div>
    `);
  };

  /** Seite ohne Token: ehrlich sagen, wo der Link herkommt */
  const renderWithoutToken = (/** @type {import('../session.js').SessionInfo | null} */ session) => {
    if (!root.contains(area)) return;
    render(html`
      <div class="status-box status-box-problem" role="alert">
        <p>${session?.mailDelivery === 'email'
          ? 'This page only works with the link from your password reset email.'
          : 'This page only works with a password reset link. In this development build, the link appears in the terminal where StudyMate is running.'}</p>
        <a class="text-link" href="/login/forgot">Request a link</a>
      </div>
    `);
  };

  const showDone = () => {
    pendingToken = '';
    // Alle Sessions des Kontos sind beendet: andere Tabs nachführen. Hier lädt «Sign in» die App
    // neu, damit auch die Kopfzeile den neuen Stand kennt.
    announceAuthChange();
    render(html`
      <div class="status-box" role="status" tabindex="-1" data-focus>
        <p class="status-box-title">Your password has been changed.</p>
        <p>You're signed out on all devices. Sign in with your new password.</p>
      </div>
      <a class="btn btn-primary btn-lg login-submit" href="/login" data-action="sign-in">Sign in</a>
    `);
    area.querySelector('[data-action="sign-in"]')?.addEventListener('click', (event) => {
      event.preventDefault();
      location.assign('/login');
    });
  };

  const showForm = () => {
    render(html`
      <form class="login-form" novalidate>
        <label class="field-label" for="new-password">New password</label>
        <input class="input" id="new-password" name="new-password" type="password" autocomplete="new-password"
          enterkeyhint="done" required aria-describedby="password-hint">
        <p class="field-hint" id="password-hint">At least ${String(PASSWORD_MIN)} characters.</p>
        <p class="field-error" id="password-error" role="alert"></p>
        <button class="btn btn-primary btn-lg login-submit" type="submit">Save new password</button>
        <div class="login-status" role="status"></div>
      </form>
    `);
    const form = /** @type {HTMLFormElement} */ (area.querySelector('.login-form'));
    const password = /** @type {HTMLInputElement} */ (area.querySelector('#new-password'));
    const error = /** @type {HTMLElement} */ (area.querySelector('#password-error'));
    const status = /** @type {HTMLElement} */ (area.querySelector('.login-status'));
    const submit = /** @type {HTMLButtonElement} */ (area.querySelector('.login-submit'));

    const clearMessages = () => {
      error.textContent = '';
      status.replaceChildren();
      password.removeAttribute('aria-invalid');
      password.setAttribute('aria-describedby', 'password-hint');
    };
    /** @param {string} message */
    const showPasswordError = (message) => {
      error.textContent = message;
      password.setAttribute('aria-invalid', 'true');
      password.setAttribute('aria-describedby', 'password-hint password-error');
      password.focus();
    };
    /** @param {string} message */
    const showProblem = (message) => {
      renderHtml(status, html`<div class="status-box status-box-problem"><p>${message}</p></div>`);
    };

    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      if (submit.getAttribute('aria-disabled') === 'true') return;
      clearMessages();
      if (password.value === '') {
        showPasswordError('Enter a new password.');
        return;
      }
      const tooWeak = passwordProblem(password.value);
      if (tooWeak) {
        showPasswordError(tooWeak);
        return;
      }
      // aria-disabled statt disabled: Der Fokus bleibt auf dem Knopf
      submit.setAttribute('aria-disabled', 'true');
      submit.textContent = 'Saving…';
      try {
        const res = await postAuth('/api/auth/reset-password', { token, newPassword: password.value });
        if (res.ok) {
          showDone();
          return;
        }
        const code = String((await res.json().catch(() => ({})))?.code ?? '');
        if (res.status === 429) showProblem(MESSAGES.rateLimit);
        else if (code === 'INVALID_TOKEN' || code === 'USER_NOT_FOUND') {
          pendingToken = '';
          showInvalid(MESSAGES.invalid);
        }
        else if (code === 'PASSWORD_TOO_SHORT' || code === 'PASSWORD_TOO_LONG') showPasswordError(passwordProblem(password.value) ?? MESSAGES.unknown);
        else showProblem(MESSAGES.unknown);
      } catch {
        // Netz weg: Das Token gilt noch (oder ist schon eingelöst; dann sagt es der nächste Versuch)
        showProblem(MESSAGES.offline);
      } finally {
        if (area.contains(submit)) {
          submit.removeAttribute('aria-disabled');
          submit.textContent = 'Save new password';
        }
      }
    });
    password.addEventListener('input', () => {
      if (error.textContent || status.childElementCount) clearMessages();
    });
  };

  if (token) {
    showForm();
    return undefined;
  }
  // Ohne Token: Hinweis passend zum Versand; kommt der Status später, wird neu gezeichnet
  const onSession = () => renderWithoutToken(currentSession());
  document.addEventListener(SESSION_EVENT, onSession);
  void sessionReady().then(renderWithoutToken);
  return () => document.removeEventListener(SESSION_EVENT, onSession);
}
