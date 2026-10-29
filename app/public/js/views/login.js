// Anmeldeseite: eine Schul-E-Mail, kein Passwort. Texte wie im StudyMate-Entwurf.
// Der Server schickt den Link; in der Entwicklung landet er im Terminal statt im Postfach,
// und die Seite sagt das ehrlich. Sätze aus dem Prototyp, die noch nicht stimmen (Fortschritt
// und Dateien «on your account», «free of charge»), fehlen bis zu ihrer Funktion; das
// Projektteam mit Fotos braucht vorher das Einverständnis beider Personen.
// Wer schon mit Konto angemeldet ist, sieht das statt des Formulars; Gäste erfahren, dass ihre
// Daten beim Anmelden mitkommen. Solange der Status lädt, wartet das Absenden darauf.
import { SCHOOL_EMAIL_DOMAIN, SCHOOL_EMAIL_ERRORS, checkSchoolEmail } from '../../../shared/school-email.js';
import { html, renderHtml } from '../html.js';
import { showNotice } from '../notice.js';
import { navigate, refreshView } from '../router.js';
import {
  SESSION_EVENT, continueAsGuest, currentSession, describeSession, guestErrorText, postAuth, sessionReady,
} from '../session.js';

export const title = 'Sign in';

const SERVER_ERRORS = {
  addressLimit: 'You asked for several links for this address. Wait 15 minutes, then try again.',
  rateLimit: 'There are too many sign-in requests right now. Wait a minute, then try again.',
  offline: "StudyMate can't be reached. Check your connection and try again.",
  unknown: 'Something went wrong. Try again.',
};

/**
 * Ersetzt den Inhalt; lag der Fokus in der Seite, bekommt ihn die neue Überschrift.
 * @param {HTMLElement} root
 * @param {import('../html.js').SafeHtml} content
 */
function replaceKeepingFocus(root, content) {
  const hadFocus = root.contains(document.activeElement);
  renderHtml(root, content);
  const heading = root.querySelector('h1');
  if (hadFocus && heading instanceof HTMLElement) heading.focus();
}

/**
 * @param {HTMLElement} root
 * @param {string} email
 */
function showSignedIn(root, email) {
  replaceKeepingFocus(root, html`
    <div class="page login-page">
      <div class="login-card">
        <h1 class="login-title" tabindex="-1">You're already signed in</h1>
        <p class="login-intro">You're signed in as <span class="break-anywhere">${email}</span>.
          To use another account, sign out first.</p>
        <a class="btn btn-primary btn-lg login-submit" href="/">Go to the start page</a>
      </div>
    </div>
  `);
}

/** @param {HTMLElement} root */
export function show(root) {
  const known = currentSession();
  if (known?.user && !known.user.isGuest) {
    showSignedIn(root, known.user.email ?? '');
    return;
  }

  renderHtml(root, html`
    <div class="page login-page">
      <div class="login-card">
        <h1 class="login-title" tabindex="-1">Sign in</h1>
        <p class="login-intro">Use your school email address.</p>
        <p class="login-intro login-guest-note" hidden>You're using StudyMate as a guest. When you sign in in this browser,
          what you saved as a guest is added to your account.</p>
        <form class="login-form" novalidate>
          <label class="field-label" for="email">School email</label>
          <input class="input" id="email" name="email" type="email" autocomplete="email"
            autocapitalize="none" spellcheck="false" enterkeyhint="send" required
            placeholder="${`firstname.lastname@${SCHOOL_EMAIL_DOMAIN}`}">
          <p class="field-error" id="email-error" role="alert"></p>
          <button class="btn btn-primary btn-lg login-submit" type="submit">Send sign-in link</button>
          <div class="login-status" role="status"></div>
        </form>
        <div class="login-guest">
          <p>
            No school account?
            <a class="text-link" href="/" data-action="guest">Continue without signing in</a>
          </p>
          <p class="field-error" id="guest-error" role="alert"></p>
        </div>
      </div>
    </div>
  `);

  const form = /** @type {HTMLFormElement} */ (root.querySelector('.login-form'));
  const input = /** @type {HTMLInputElement} */ (root.querySelector('#email'));
  const error = /** @type {HTMLElement} */ (root.querySelector('#email-error'));
  const status = /** @type {HTMLElement} */ (root.querySelector('.login-status'));
  const submit = /** @type {HTMLButtonElement} */ (root.querySelector('.login-submit'));
  const guestNote = /** @type {HTMLElement} */ (root.querySelector('.login-guest-note'));
  const guestBlock = /** @type {HTMLElement} */ (root.querySelector('.login-guest'));
  const guestLink = /** @type {HTMLAnchorElement} */ (root.querySelector('[data-action="guest"]'));
  const guestError = /** @type {HTMLElement} */ (root.querySelector('#guest-error'));

  const controller = new AbortController();
  /** Formular schon benutzt: dann nicht mehr durch den Hinweis für Angemeldete ersetzen */
  let used = false;

  // Status kommt evtl. erst nach dem Zeichnen: Konto → Hinweis statt Formular, Gast → Hinweis
  const adapt = (/** @type {import('../session.js').SessionInfo | null} */ session) => {
    if (!root.contains(form) || controller.signal.aborted) return;
    if (session?.user && !session.user.isGuest && !used) {
      showSignedIn(root, session.user.email ?? '');
      return;
    }
    guestNote.hidden = !session?.user?.isGuest;
    guestBlock.hidden = Boolean(session?.user?.isGuest);
  };
  if (known) adapt(known);
  else void sessionReady().then(adapt);
  // Kommt der Status erst später (Fehler beim Start), passt sich die Seite an, ohne Eingaben zu verlieren
  const onSession = () => adapt(currentSession());
  document.addEventListener(SESSION_EVENT, onSession);

  const clearMessages = () => {
    error.textContent = '';
    status.replaceChildren();
    input.removeAttribute('aria-invalid');
    input.removeAttribute('aria-describedby');
  };

  /**
   * @param {string} message
   * @param {{ invalid: boolean }} options invalid nur, wenn die Eingabe selbst falsch ist
   */
  const showError = (message, { invalid }) => {
    error.textContent = message;
    if (!invalid) return;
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
    if (submit.getAttribute('aria-disabled') === 'true') return;
    clearMessages();
    const result = checkSchoolEmail(input.value);
    if (!result.ok) {
      showError(SCHOOL_EMAIL_ERRORS[result.problem], { invalid: true });
      return;
    }

    // aria-disabled statt disabled: Der Fokus bleibt auf dem Knopf
    submit.setAttribute('aria-disabled', 'true');
    submit.textContent = 'Sending…';
    used = true;
    try {
      // Erst wissen, wer angemeldet ist: Ein Konto bekommt den Hinweis statt eines neuen Links
      const session = await sessionReady();
      if (session?.user && !session.user.isGuest) {
        showSignedIn(root, session.user.email ?? '');
        return;
      }
      const res = await postAuth('/api/auth/sign-in/magic-link', { email: result.email });
      if (res.ok) {
        showSent(result.email);
        return;
      }
      const body = await res.json().catch(() => ({}));
      if (body?.code === 'DOMAIN_NOT_ALLOWED') showError(SCHOOL_EMAIL_ERRORS.domain, { invalid: true });
      else if (body?.code === 'ADDRESS_RATE_LIMITED') showError(SERVER_ERRORS.addressLimit, { invalid: false });
      else if (res.status === 429) showError(SERVER_ERRORS.rateLimit, { invalid: false });
      else showError(SERVER_ERRORS.unknown, { invalid: false });
    } catch {
      showError(SERVER_ERRORS.offline, { invalid: false });
    } finally {
      submit.removeAttribute('aria-disabled');
      submit.textContent = 'Send sign-in link';
    }
  });

  input.addEventListener('input', () => {
    if (error.textContent || status.childElementCount) clearMessages();
  });

  // Ohne Konto weiter: Gast anlegen (damit Module und Prüfungsdaten gespeichert werden), dann zur
  // Startseite, ausser man hat die Seite inzwischen verlassen.
  guestLink.addEventListener('click', async (event) => {
    event.preventDefault();
    if (guestLink.getAttribute('aria-disabled') === 'true') return;
    guestLink.setAttribute('aria-disabled', 'true');
    guestLink.textContent = 'Continuing as a guest…';
    guestError.textContent = '';
    try {
      const session = await continueAsGuest();
      // Seite inzwischen verlassen: nicht zurückholen, aber die jetzige Seite kennt den Gast noch nicht
      if (controller.signal.aborted) {
        refreshView();
        return;
      }
      navigate('/');
      showNotice(describeSession(session));
    } catch (error) {
      if (controller.signal.aborted) return;
      guestLink.removeAttribute('aria-disabled');
      guestLink.textContent = 'Continue without signing in';
      guestError.textContent = guestErrorText(error);
    }
  });

  return () => {
    controller.abort();
    document.removeEventListener(SESSION_EVENT, onSession);
  };
}
