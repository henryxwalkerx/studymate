// Anfragen an die Anmeldung so, wie Browser und Bestätigungsseite sie stellen. Gemeinsam für
// auth.test.js und auth-guards.test.js (jede Datei läuft mit eigenem Server und eigenem IP-Limit).
import assert from 'node:assert/strict';
import { request } from './test-server.js';

/** @typedef {Awaited<ReturnType<typeof import('./test-server.js').startTestServer>>} TestServer */

/**
 * @param {() => TestServer} getServer liefert den Server erst beim Aufruf (er startet in before())
 */
export function authClient(getServer) {
  /** @param {string} [cookie] */
  const sameOrigin = (cookie) => ({
    'Content-Type': 'application/json',
    Origin: getServer().origin,
    ...(cookie ? { Cookie: cookie } : {}),
  });

  return {
    sameOrigin,

    /**
     * @param {string} email
     * @param {string} [cookie]
     */
    requestLink(email, cookie) {
      return request(getServer().port, 'POST', '/api/auth/sign-in/magic-link', {
        headers: sameOrigin(cookie),
        body: JSON.stringify({ email }),
      });
    },

    /** Token aus dem zuletzt «verschickten» Link */
    lastToken() {
      const { sent } = getServer();
      const url = new URL(sent[sent.length - 1].url);
      return new URLSearchParams(url.hash.slice(1)).get('token') ?? '';
    },

    /**
     * Löst ein Token so ein wie die Bestätigungsseite: eigener Header, Weiterleitung bei Erfolg
     * auf /login/confirm?signed-in=1, bei Fehlern auf /login/confirm?error=…
     * @param {string} token
     * @param {string} [cookie]
     * @param {Record<string, string>} [extraHeaders]
     */
    verify(token, cookie, extraHeaders = {}) {
      const params = new URLSearchParams({ token, callbackURL: '/login/confirm?signed-in=1', errorCallbackURL: '/login/confirm' });
      return request(getServer().port, 'GET', `/api/auth/magic-link/verify?${params}`, {
        headers: { 'X-StudyMate-Confirm': '1', ...(cookie ? { Cookie: cookie } : {}), ...extraHeaders },
      });
    },

    /** Anzahl Nutzer (Konten und Gäste) */
    userCount() {
      return Number(getServer().app.db.prepare('SELECT count(*) AS n FROM "user"').get()?.n);
    },

    /** @param {string} cookie */
    async session(cookie) {
      const res = await request(getServer().port, 'GET', '/api/session', { headers: { Cookie: cookie } });
      assert.equal(res.status, 200);
      assert.equal(res.headers['cache-control'], 'no-store');
      return res.json;
    },
  };
}

/**
 * Fängt alles ab, was der Server während fn() ins Terminal schreibt.
 * @param {() => Promise<unknown>} fn
 */
export async function captureConsole(fn) {
  /** @type {string[]} */
  const lines = [];
  const originals = { error: console.error, warn: console.warn, log: console.log };
  for (const name of /** @type {const} */ (['error', 'warn', 'log'])) {
    console[name] = (...args) => void lines.push(args.map((arg) => (arg instanceof Error ? `${arg.name}: ${arg.message}` : String(arg))).join(' '));
  }
  try {
    await fn();
  } finally {
    Object.assign(console, originals);
  }
  return lines;
}
