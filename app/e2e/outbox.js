// Liest Anmeldelinks und Links zum Zurücksetzen des Passworts aus der Outbox des
// Entwicklungs-Mailers (nur Browser-Tests).
import fs from 'node:fs';
import path from 'node:path';

const OUTBOX = path.resolve(import.meta.dirname, '..', 'test-results', 'e2e', 'outbox.jsonl');

/**
 * Letzter Anmeldelink für eine Adresse, oder null.
 * @param {string} email
 * @param {string} [outbox] Outbox eines anderen Test-Servers (z. B. des Servers mit KI)
 * @returns {string | null}
 */
export function lastSignInLink(email, outbox = OUTBOX) {
  return lastLink(email, 'sign-in', outbox);
}

/**
 * Letzter Link zum Zurücksetzen des Passworts für eine Adresse, oder null.
 * @param {string} email
 */
export function lastResetLink(email) {
  return lastLink(email, 'reset', OUTBOX);
}

/**
 * @param {string} email
 * @param {'sign-in' | 'reset'} kind Anmeldelinks stehen ohne «kind» in der Outbox
 * @param {string} outbox
 * @returns {string | null}
 */
function lastLink(email, kind, outbox) {
  if (!fs.existsSync(outbox)) return null;
  const entries = fs.readFileSync(outbox, 'utf8').trim().split('\n').filter(Boolean)
    .map((line) => /** @type {{ kind?: string, email: string, url: string }} */ (JSON.parse(line)))
    .filter((entry) => entry.email === email.toLowerCase() && (entry.kind ?? 'sign-in') === kind);
  return entries.length > 0 ? entries[entries.length - 1].url : null;
}
