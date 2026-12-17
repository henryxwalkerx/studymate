// Anmeldelinks, wie Better Auth 1.7.14 sie speichert (Plugin magic-link mit storeToken 'hashed'):
// Tabelle «verification», identifier = «magic-link:» plus SHA-256 des Tokens (base64url), value =
// JSON mit type und email. Wer diese Annahme ändert, muss auth.test.js anpassen; die Tests
// prüfen sie gegen das echte Paket.
import { createHash } from 'node:crypto';

const TOKEN_FORMAT = /^[A-Za-z0-9_-]{16,256}$/;

/** @param {string} token */
export function signInLinkIdentifier(token) {
  return `magic-link:${createHash('sha256').update(token).digest('base64url')}`;
}

/**
 * Adresse zu einem noch gültigen Anmeldelink, ohne ihn einzulösen. Die Bestätigungsseite zeigt
 * damit, für welches Konto «Sign in» gilt (gegen untergeschobene Links). Wer das Token hat,
 * könnte es ohnehin einlösen; die Antwort verrät also nichts Neues.
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {unknown} token
 * @param {Date} [now]
 * @returns {string | null}
 */
export function emailForSignInLink(db, token, now = new Date()) {
  if (typeof token !== 'string' || !TOKEN_FORMAT.test(token)) return null;
  const row = db.prepare('SELECT "value", "expiresAt" FROM "verification" WHERE "identifier" = ?').get(signInLinkIdentifier(token));
  if (!row || typeof row.expiresAt !== 'string' || row.expiresAt <= now.toISOString()) return null;
  try {
    const value = JSON.parse(String(row.value));
    return value?.type === 'magic-link' && typeof value.email === 'string' ? value.email.trim().toLowerCase() : null;
  } catch {
    return null;
  }
}

/**
 * Löscht einen Link, der nicht verschickt wird (Better Auth legt ihn vor dem Versand an).
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {string} token
 */
export function deleteSignInLink(db, token) {
  db.prepare('DELETE FROM "verification" WHERE "identifier" = ?').run(signInLinkIdentifier(token));
}

/**
 * Löscht einen Link zum Zurücksetzen des Passworts, der nicht verschickt wird. Better Auth
 * speichert ihn mit verification.storeIdentifier «hashed» (auth.js): als SHA-256 (base64url) des
 * ganzen Identifiers «reset-password:<Token>».
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {string} identifier «reset-password:<Token>»
 */
export function deleteResetToken(db, identifier) {
  db.prepare('DELETE FROM "verification" WHERE "identifier" = ?').run(createHash('sha256').update(identifier).digest('base64url'));
}

/**
 * Löscht alle noch offenen Links zum Zurücksetzen eines Kontos (nach einem erfolgreichen
 * Zurücksetzen). Better Auth speichert bei diesen Links die Nutzer-ID als value.
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {string} userId
 */
export function deleteResetTokensOf(db, userId) {
  db.prepare('DELETE FROM "verification" WHERE "value" = ?').run(userId);
}
