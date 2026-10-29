// Anmeldeseite: eine Schul-E-Mail, kein Passwort. Texte wie im StudyMate-Entwurf.
// Der Server schickt den Link; in der Entwicklung landet er im Terminal statt im Postfach,
// und die Seite sagt das ehrlich. Sätze aus dem Prototyp, die noch nicht stimmen (Fortschritt
// und Dateien «on your account», «free of charge»), fehlen bis zu ihrer Funktion; das
// Projektteam mit Fotos braucht vorher das Einverständnis beider Personen.
import { SCHOOL_EMAIL_DOMAIN, SCHOOL_EMAIL_ERRORS, checkSchoolEmail } from '../../../shared/school-email.js';
import { html, renderHtml } from '../html.js';
import { navigate } from '../router.js';
import { currentSession, loadSession, postAuth, renderAccount } from '../session.js';

export const title = 'Sign in';

const SERVER_ERRORS = {
  addressLimit: 'You asked for several links for this address. Wait 15 minutes, then try again.',
  rateLimit: 'There are too many sign-in requests right now. Wait a minute, then try again.',
  offline: "StudyMate can't be reached. Check your connection and try again.",
  unknown: 'Something went wrong. Try again.',
};

/** @param {HTMLElement} root */
export function show(root) {
  renderHtml(root, html`
    <div class="page login-page">
      <div class="login-card">
        <h1 class="login-title" tabindex="-1">Sign in</h1>
        <p class="login-intro">Use your school email address.</p>
        <form class="login-form" novalidate>
          <label class="field-label" for="email">School email</label>
          <input class="input" id="email" name="email" type="email" autocomplete="email"
            autocapitalize="none" spellcheck="false" enterkeyhint="send" required
            placeholder="${`firstname.lastname@${SCHOOL_EMAIL_DOMAIN}`}">
          <p class="field-error" id="email-error" role="alert"></p>
          <button class="btn btn-primary btn-lg login-submit" type="submit">Send sign-in link</button>
          <div class="login-status" role="status"></div>
        </form>
        <p class="login-guest">
          No school account?
          <a class="text-link" href="/" data-action="guest">Continue without signing in</a>
        </p>
      </div>
    </div>
  `);

  const form = /** @type {HTMLFormElement} */ (root.querySelector('.login-form'));
  const input = /** @type {HTMLInputElement} */ (root.querySelector('#email'));
  const error = /** @type {HTMLElement} */ (root.querySelector('#email-error'));
  const status = /** @type {HTMLElement} */ (root.querySelector('.login-status'));
  const submit = /** @type {HTMLButtonElement} */ (root.querySelector('.login-submit'));
  const guestLink = /** @type {HTMLAnchorElement} */ (root.querySelector('[data-action="guest"]'));

  const clearMessages = () => {
    error.textContent = '';
    status.replaceChildren();
    input.removeAttribute('aria-invalid');
    input.removeAttribute('aria-describedby');
  };

  /** @param {string} message */
  const showError = (message) => {
    error.textContent = message;
    input.setAttribute('aria-invalid', 'true');
    input.setAttribute('aria-describedby', 'email-error');
    input.focus();
  };

  /** @param {string} email */
  const showSent = (email) => {
    const delivery = currentSession()?.mailDelivery ?? 'terminal';
    renderHtml(status, delivery === 'email'
      ? html`
        <div class="status-box">
          <p class="status-box-title">Check your inbox</p>
          <p>We sent a sign-in link to <span class="break-anywhere">${email}</span>. It works for 10 minutes.
            Open it in this browser.</p>
        </div>`
      : html`
        <div class="status-box">
          <p class="status-box-title">Sign-in link created – no email was sent</p>
          <p>This is a development build. The link for <span class="break-anywhere">${email}</span> is in the
            terminal where StudyMate is running. Open it in this browser within 10 minutes.</p>
        </div>`);
  };

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (submit.disabled) return;
    clearMessages();
    const result = checkSchoolEmail(input.value);
    if (!result.ok) {
      showError(SCHOOL_EMAIL_ERRORS[result.problem]);
      return;
    }

    submit.disabled = true;
    try {
      const res = await postAuth('/api/auth/sign-in/magic-link', { email: result.email });
      if (res.ok) {
        showSent(result.email);
        return;
      }
      const body = await res.json().catch(() => ({}));
      if (body?.code === 'DOMAIN_NOT_ALLOWED') showError(SCHOOL_EMAIL_ERRORS.domain);
      else if (body?.code === 'ADDRESS_RATE_LIMITED') showError(SERVER_ERRORS.addressLimit);
      else if (res.status === 429) showError(SERVER_ERRORS.rateLimit);
      else showError(SERVER_ERRORS.unknown);
    } catch {
      showError(SERVER_ERRORS.offline);
    } finally {
      submit.disabled = false;
    }
  });

  input.addEventListener('input', () => {
    if (error.textContent || status.childElementCount) clearMessages();
  });

  // Ohne Konto weiter: Gast anlegen (damit später Fortschritt gespeichert werden kann), dann zur Startseite
  guestLink.addEventListener('click', async (event) => {
    event.preventDefault();
    if (guestLink.getAttribute('aria-disabled') === 'true') return;
    guestLink.setAttribute('aria-disabled', 'true');
    try {
      if (!currentSession()?.user) {
        await postAuth('/api/auth/sign-in/anonymous');
        await loadSession();
        renderAccount();
      }
    } catch {
      // Ohne Gast-Konto geht es trotzdem weiter; gespeichert wird dann noch nichts
    }
    navigate('/');
  });
}
