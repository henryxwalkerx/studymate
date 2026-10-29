// Anmeldestatus im Browser und Konto-Bereich der Kopfzeile.
// Der Server sagt über /api/session, wer angemeldet ist (Konto, Gast oder niemand) und wie
// Anmeldelinks ankommen (in der Entwicklung im Terminal statt per Mail).
import { html, renderHtml } from './html.js';

/**
 * @typedef {object} SessionInfo
 * @property {{ isGuest: boolean, email: string | null } | null} user
 * @property {'terminal' | 'email'} mailDelivery
 */

/** @type {SessionInfo | null} */
let current = null;

/** @returns {Promise<SessionInfo>} */
export async function loadSession() {
  const res = await fetch('/api/session', { cache: 'no-store', credentials: 'same-origin' });
  if (!res.ok) throw new Error(`Anmeldestatus nicht lesbar (${res.status})`);
  current = /** @type {SessionInfo} */ (await res.json());
  return current;
}

/** Zuletzt geladener Status (oder null, solange er lädt) */
export function currentSession() {
  return current;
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

/** Zeichnet den Konto-Bereich der Kopfzeile neu. */
export function renderAccount() {
  const slot = document.getElementById('account');
  if (!slot) return;
  const user = current?.user ?? null;
  if (user && !user.isGuest) {
    renderHtml(slot, html`
      <span class="account-email" title="${user.email}">${user.email}</span>
      <button class="btn btn-secondary" type="button" data-action="sign-out">Sign out</button>
    `);
  } else {
    renderHtml(slot, html`
      ${user?.isGuest ? html`<span class="chip account-guest">Guest</span>` : ''}
      <a class="btn btn-secondary topbar-signin" href="/login"${location.pathname === '/login' ? html` aria-current="page"` : ''}>Sign in</a>
    `);
  }
}

/** Lädt den Status und richtet «Sign out» ein (Abmelden mit vollem Neuladen, damit nichts stehen bleibt). */
export async function setupAccount() {
  document.getElementById('account')?.addEventListener('click', async (event) => {
    const button = event.target instanceof Element ? event.target.closest('[data-action="sign-out"]') : null;
    if (!(button instanceof HTMLButtonElement)) return;
    button.disabled = true;
    try {
      await postAuth('/api/auth/sign-out');
    } finally {
      location.assign('/');
    }
  });
  try {
    await loadSession();
  } catch {
    current = null;
  }
  renderAccount();
}
