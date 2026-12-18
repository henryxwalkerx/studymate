// Anmeldeseite: E-Mail und Passwort, jede Adresse (Entscheid 13.12.2026; vorher Magic Link nur für
// Schuladressen). Zwei Modi im selben Formular: «Sign in» und «Create account». Keine
// Bestätigungsmail; «Forgot your password?» (nur beim Anmelden) führt auf /login/forgot.
// Wer schon mit Konto angemeldet ist, sieht das statt des Formulars;
// Gäste erfahren, dass ihre Daten beim Anmelden mitkommen. Solange der Status lädt, wartet das
// Absenden darauf. Nach dem Anmelden lädt die App neu, damit überall der neue Stand gilt.
import { EMAIL_ERRORS, PASSWORD_MIN, checkEmail, passwordProblem } from '../../../shared/email.js';
import { html, renderHtml } from '../html.js';
import { flashSessionNotice, showNotice } from '../notice.js';
import { navigate, refreshView } from '../router.js';
import {
  SESSION_EVENT, announceAuthChange, continueAsGuest, currentSession, describeSession, guestErrorText, postAuth, sessionReady,
} from '../session.js';

export const title = 'Sign in';

const SERVER_ERRORS = {
  wrongPassword: 'The email or the password is wrong.',
  exists: 'There is already an account for this address. Sign in instead.',
  rateLimit: 'There are too many sign-in requests right now. Wait a minute, then try again.',
  passwordLimit: 'There were too many attempts with a wrong password. Wait 15 minutes, or choose a new password with “Forgot your password?”.',
  offline: "StudyMate can't be reached. Check your connection and try again.",
  unknown: 'Something went wrong. Try again.',
};

/** Texte je Modus */
const MODES = {
  signIn: {
    heading: 'Sign in', submit: 'Sign in', busy: 'Signing in…', autocomplete: 'current-password',
    switchText: 'No account yet?', switchLink: 'Create an account',
  },
  signUp: {
    heading: 'Create an account', submit: 'Create account', busy: 'Creating your account…', autocomplete: 'new-password',
    switchText: 'Already have an account?', switchLink: 'Sign in',
  },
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

  /** @type {'signIn' | 'signUp'} */
  let mode = 'signIn';

  renderHtml(root, html`
    <div class="page login-page">
      <div class="login-card">
        <h1 class="login-title" tabindex="-1">Sign in</h1>
        <p class="login-intro">Use your email address, for example your school email.</p>
        <p class="login-intro login-guest-note" hidden>You're using StudyMate as a guest. When you sign in in this browser,
          what you saved as a guest is added to your account.</p>
        <form class="login-form" novalidate>
          <label class="field-label" for="email">Email</label>
          <input class="input" id="email" name="email" type="email" autocomplete="username"
            autocapitalize="none" spellcheck="false" required placeholder="firstname.lastname@school.ch">
          <p class="field-error" id="email-error" role="alert"></p>
          <label class="field-label login-password-label" for="password">Password</label>
          <input class="input" id="password" name="password" type="password" autocomplete="current-password"
            enterkeyhint="go" required>
          <p class="field-hint" id="password-hint" hidden>At least ${String(PASSWORD_MIN)} characters.</p>
          <p class="field-error" id="password-error" role="alert"></p>
          <p class="login-forgot"><a class="text-link" href="/login/forgot">Forgot your password?</a></p>
          <button class="btn btn-primary btn-lg login-submit" type="submit">Sign in</button>
          <div class="login-status" role="status"></div>
        </form>
        <p class="login-switch">
          <span class="login-switch-text">No account yet?</span>
          <a class="text-link" href="/login" data-action="switch">Create an account</a>
        </p>
        <div class="login-guest">
          <p>
            Just looking around?
            <a class="text-link" href="/" data-action="guest">Continue without signing in</a>
          </p>
          <p class="field-error" id="guest-error" role="alert"></p>
        </div>
      </div>
    </div>
  `);

  const form = /** @type {HTMLFormElement} */ (root.querySelector('.login-form'));
  const heading = /** @type {HTMLElement} */ (root.querySelector('.login-title'));
  const input = /** @type {HTMLInputElement} */ (root.querySelector('#email'));
  const password = /** @type {HTMLInputElement} */ (root.querySelector('#password'));
  const passwordHint = /** @type {HTMLElement} */ (root.querySelector('#password-hint'));
  const forgot = /** @type {HTMLElement} */ (root.querySelector('.login-forgot'));
  const error = /** @type {HTMLElement} */ (root.querySelector('#email-error'));
  const passwordError = /** @type {HTMLElement} */ (root.querySelector('#password-error'));
  const status = /** @type {HTMLElement} */ (root.querySelector('.login-status'));
  const submit = /** @type {HTMLButtonElement} */ (root.querySelector('.login-submit'));
  const switchText = /** @type {HTMLElement} */ (root.querySelector('.login-switch-text'));
  const switchLink = /** @type {HTMLAnchorElement} */ (root.querySelector('[data-action="switch"]'));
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

  /** @param {HTMLInputElement} field */
  const markValid = (field) => {
    field.removeAttribute('aria-invalid');
    field.removeAttribute('aria-describedby');
  };
  const clearMessages = () => {
    error.textContent = '';
    passwordError.textContent = '';
    status.replaceChildren();
    markValid(input);
    markValid(password);
    if (mode === 'signUp') password.setAttribute('aria-describedby', 'password-hint');
  };

  /**
   * @param {string} message
   * @param {HTMLInputElement | null} field das falsch ausgefüllte Feld; null bei Problemen ohne Eingabefehler
   */
  const showError = (message, field) => {
    if (!field) {
      renderHtml(status, html`<div class="status-box status-box-problem"><p>${message}</p></div>`);
      return;
    }
    const target = field === input ? error : passwordError;
    target.textContent = message;
    field.setAttribute('aria-invalid', 'true');
    field.setAttribute('aria-describedby', target.id);
    field.focus();
  };

  /** @param {'signIn' | 'signUp'} next */
  const setMode = (next) => {
    mode = next;
    const texts = MODES[mode];
    heading.textContent = texts.heading;
    submit.textContent = texts.submit;
    switchText.textContent = texts.switchText;
    switchLink.textContent = texts.switchLink;
    password.autocomplete = /** @type {AutoFill} */ (texts.autocomplete);
    passwordHint.hidden = mode !== 'signUp';
    forgot.hidden = mode !== 'signIn';
    document.title = `${texts.heading} – StudyMate`;
    clearMessages();
  };

  switchLink.addEventListener('click', (event) => {
    event.preventDefault();
    setMode(mode === 'signIn' ? 'signUp' : 'signIn');
    input.focus();
  });

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (submit.getAttribute('aria-disabled') === 'true') return;
    clearMessages();
    const result = checkEmail(input.value);
    if (!result.ok) {
      showError(EMAIL_ERRORS[result.problem], input);
      return;
    }
    if (password.value === '') {
      showError('Enter your password.', password);
      return;
    }
    const tooWeak = mode === 'signUp' ? passwordProblem(password.value) : null;
    if (tooWeak) {
      showError(tooWeak, password);
      return;
    }

    // aria-disabled statt disabled: Der Fokus bleibt auf dem Knopf
    const texts = MODES[mode];
    submit.setAttribute('aria-disabled', 'true');
    submit.textContent = texts.busy;
    used = true;
    try {
      // Erst wissen, wer angemeldet ist: Ein Konto bekommt den Hinweis statt einer zweiten Anmeldung
      const session = await sessionReady();
      if (session?.user && !session.user.isGuest) {
        showSignedIn(root, session.user.email ?? '');
        return;
      }
      const res = mode === 'signUp'
        ? await postAuth('/api/auth/sign-up/email', { email: result.email, password: password.value, name: result.email.split('@')[0] })
        : await postAuth('/api/auth/sign-in/email', { email: result.email, password: password.value });
      if (res.ok) {
        announceAuthChange();
        flashSessionNotice();
        location.assign('/');
        return;
      }
      const body = await res.json().catch(() => ({}));
      const code = String(body?.code ?? '');
      if (code === 'PASSWORD_RATE_LIMITED') showError(SERVER_ERRORS.passwordLimit, null);
      else if (res.status === 429) showError(SERVER_ERRORS.rateLimit, null);
      else if (code === 'INVALID_EMAIL') showError(EMAIL_ERRORS.format, input);
      else if (code === 'INVALID_EMAIL_OR_PASSWORD') showError(SERVER_ERRORS.wrongPassword, null);
      else if (code.startsWith('USER_ALREADY_EXISTS')) showError(SERVER_ERRORS.exists, input);
      else if (code === 'PASSWORD_TOO_SHORT' || code === 'PASSWORD_TOO_LONG') showError(passwordProblem(password.value) ?? SERVER_ERRORS.unknown, password);
      else showError(SERVER_ERRORS.unknown, null);
    } catch {
      showError(SERVER_ERRORS.offline, null);
    } finally {
      submit.removeAttribute('aria-disabled');
      submit.textContent = MODES[mode].submit;
    }
  });

  for (const field of [input, password]) {
    field.addEventListener('input', () => {
      if (error.textContent || passwordError.textContent || status.childElementCount) clearMessages();
    });
  }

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
