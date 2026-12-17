// «Forgot your password?»: Adresse eingeben, StudyMate verschickt einen Link zum Zurücksetzen.
// Die Antwort ist immer dieselbe, ob es ein Konto gibt oder nicht (verrät keine Adressen); die
// Seite sagt das auch so. Ohne Mailversand (Entwicklung) sagt sie ehrlich, dass der Link im
// Terminal erscheint und keine Mail kommt.
import { EMAIL_ERRORS, checkEmail } from '../../../shared/email.js';
import { html, renderHtml } from '../html.js';
import { SESSION_EVENT, currentSession, postAuth, sessionReady } from '../session.js';

export const title = 'Reset your password';

/** So lange gilt der Link (wie RESET_VALID_SECONDS in server/auth.js) */
const VALID_MINUTES = 30;

const MESSAGES = {
  rateLimit: 'There are too many requests right now. Wait a minute, then try again.',
  offline: "StudyMate can't be reached. Check your connection and try again.",
  unknown: 'Something went wrong. Try again.',
};

/**
 * Wo der Link ankommt, je nach Versand
 * @param {import('../session.js').SessionInfo | null} session
 */
const viaTerminal = (session) => session?.mailDelivery !== 'email';

/** @param {HTMLElement} root */
export function show(root) {
  renderHtml(root, html`
    <div class="page login-page">
      <div class="login-card">
        <h1 class="login-title" tabindex="-1">Forgot your password?</h1>
        <div class="forgot-body">
          <p class="login-intro">Enter the email address of your account. You'll get a link to choose a new password.</p>
          <p class="login-intro forgot-dev-note" hidden>In this development build, no email is sent: the link appears in
            the terminal where StudyMate is running.</p>
          <form class="login-form" novalidate>
            <label class="field-label" for="email">Email</label>
            <input class="input" id="email" name="email" type="email" autocomplete="username"
              autocapitalize="none" spellcheck="false" required enterkeyhint="send" placeholder="firstname.lastname@school.ch">
            <p class="field-error" id="email-error" role="alert"></p>
            <button class="btn btn-primary btn-lg login-submit" type="submit">Send link</button>
            <div class="login-status" role="status"></div>
          </form>
        </div>
        <p class="login-switch">
          <span>Remembered it?</span>
          <a class="text-link" href="/login">Sign in</a>
        </p>
      </div>
    </div>
  `);

  const body = /** @type {HTMLElement} */ (root.querySelector('.forgot-body'));
  const devNote = /** @type {HTMLElement} */ (root.querySelector('.forgot-dev-note'));
  const form = /** @type {HTMLFormElement} */ (root.querySelector('.login-form'));
  const input = /** @type {HTMLInputElement} */ (root.querySelector('#email'));
  const error = /** @type {HTMLElement} */ (root.querySelector('#email-error'));
  const status = /** @type {HTMLElement} */ (root.querySelector('.login-status'));
  const submit = /** @type {HTMLButtonElement} */ (root.querySelector('.login-submit'));

  // Hinweis zur Entwicklung erst, wenn der Status sagt, wie verschickt wird
  const adapt = () => {
    const session = currentSession();
    devNote.hidden = !session || !viaTerminal(session);
  };
  adapt();
  void sessionReady().then(adapt);
  document.addEventListener(SESSION_EVENT, adapt);

  const clearMessages = () => {
    error.textContent = '';
    status.replaceChildren();
    input.removeAttribute('aria-invalid');
    input.removeAttribute('aria-describedby');
  };

  /** @param {string} message */
  const showProblem = (message) => {
    renderHtml(status, html`<div class="status-box status-box-problem"><p>${message}</p></div>`);
  };

  /** @param {string} message */
  const showEmailError = (message) => {
    error.textContent = message;
    input.setAttribute('aria-invalid', 'true');
    input.setAttribute('aria-describedby', 'email-error');
    input.focus();
  };

  /**
   * Fertig: Formular weg, Hinweis mit Fokus (der Screenreader liest ihn vor)
   * @param {string} email
   */
  const showSent = async (email) => {
    const session = await sessionReady();
    if (!root.contains(body)) return;
    renderHtml(body, html`
      <div class="status-box" role="status" tabindex="-1" data-focus>
        <p class="status-box-title">Check ${viaTerminal(session) ? 'the terminal' : 'your email'}</p>
        <p>If there's an account for <strong class="break-anywhere">${email}</strong>,
          ${viaTerminal(session)
            ? 'a link to choose a new password now appears in the terminal where StudyMate is running. No email is sent in this development build.'
            : "we've sent it a link to choose a new password. Also check your spam folder."}
          The link works for ${String(VALID_MINUTES)} minutes.</p>
      </div>
    `);
    const target = body.querySelector('[data-focus]');
    if (target instanceof HTMLElement) target.focus();
  };

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (submit.getAttribute('aria-disabled') === 'true') return;
    clearMessages();
    const result = checkEmail(input.value);
    if (!result.ok) {
      showEmailError(EMAIL_ERRORS[result.problem]);
      return;
    }
    // aria-disabled statt disabled: Der Fokus bleibt auf dem Knopf
    submit.setAttribute('aria-disabled', 'true');
    submit.textContent = 'Sending…';
    try {
      const res = await postAuth('/api/auth/request-password-reset', { email: result.email });
      if (res.ok) {
        await showSent(result.email);
        return;
      }
      const code = String((await res.json().catch(() => ({})))?.code ?? '');
      if (res.status === 429) showProblem(MESSAGES.rateLimit);
      else if (code === 'INVALID_EMAIL' || res.status === 400) showEmailError(EMAIL_ERRORS.format);
      else showProblem(MESSAGES.unknown);
    } catch {
      showProblem(MESSAGES.offline);
    } finally {
      submit.removeAttribute('aria-disabled');
      submit.textContent = 'Send link';
    }
  });

  input.addEventListener('input', () => {
    if (error.textContent || status.childElementCount) clearMessages();
  });

  return () => document.removeEventListener(SESSION_EVENT, adapt);
}
