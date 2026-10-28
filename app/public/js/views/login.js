// Anmeldeseite: eine Schul-E-Mail, kein Passwort. Texte wie im StudyMate-Entwurf.
// Der Versand des Anmeldelinks ist noch nicht angeschlossen: Bei einer gültigen Adresse
// sagt ein Hinweis das ehrlich, statt «Signed in» oder «Check your inbox» zu zeigen.
// Sätze aus dem Prototyp, die noch nicht stimmen (Fortschritt und Dateien «on your account»,
// «free of charge»), fehlen bis zu ihrer Funktion; das Projektteam mit Fotos braucht vorher
// das Einverständnis beider Personen.
import { SCHOOL_EMAIL_DOMAIN, SCHOOL_EMAIL_ERRORS, checkSchoolEmail } from '../../../shared/school-email.js';
import { html, renderHtml } from '../html.js';

export const title = 'Sign in';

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
          <a class="text-link" href="/">Continue without signing in</a>
        </p>
      </div>
    </div>
  `);

  const form = /** @type {HTMLFormElement} */ (root.querySelector('.login-form'));
  const input = /** @type {HTMLInputElement} */ (root.querySelector('#email'));
  const error = /** @type {HTMLElement} */ (root.querySelector('#email-error'));
  const status = /** @type {HTMLElement} */ (root.querySelector('.login-status'));

  const clearMessages = () => {
    error.textContent = '';
    status.replaceChildren();
    input.removeAttribute('aria-invalid');
    input.removeAttribute('aria-describedby');
  };

  form.addEventListener('submit', (event) => {
    event.preventDefault();
    clearMessages();
    const result = checkSchoolEmail(input.value);
    if (!result.ok) {
      error.textContent = SCHOOL_EMAIL_ERRORS[result.problem];
      input.setAttribute('aria-invalid', 'true');
      input.setAttribute('aria-describedby', 'email-error');
      input.focus();
      return;
    }
    renderHtml(status, html`
      <div class="status-box">
        <p class="status-box-title">No link sent yet</p>
        <p><span class="break-anywhere">${result.email}</span> is a valid school address. Email sign-in isn't connected yet.</p>
      </div>
    `);
  });

  input.addEventListener('input', () => {
    if (error.textContent || status.childElementCount) clearMessages();
  });
}
