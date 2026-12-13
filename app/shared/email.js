// Prüft E-Mail-Adresse und Passwort für die Anmeldung mit Passwort. Läuft im Browser und auf dem
// Server (Better-Auth-Hooks): Beide wenden dieselbe Regel an, weil man den Browser umgehen kann.
// Jede Domain ist erlaubt (Entscheid 13.12.2026: «man muss nicht extra schauen, dass es die
// Schul-E-Mail ist»). Die Form ist eine Positivliste aus ASCII-Zeichen: Umlaute, Leer-, Steuer-
// und unsichtbare Zeichen sowie Homoglyphen gelten als Formatfehler.

const MAX_LENGTH = 254;
const MAX_LOCAL_LENGTH = 64;
export const PASSWORD_MIN = 8;
export const PASSWORD_MAX = 128;

// Teil vor dem @: Segmente aus [a-z0-9_+-], getrennt durch einzelne Punkte, nicht am Rand
const LOCAL_SEGMENT = /^[a-z0-9_+-]+$/;
// Domain: mindestens zwei Labels, Labels ohne Bindestrich am Rand, Endung nur Buchstaben
const DOMAIN_LABEL = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const TOP_LEVEL = /^[a-z]{2,63}$/;

/** @typedef {'empty' | 'format'} EmailProblem */
/** @typedef {{ ok: true, email: string } | { ok: false, problem: EmailProblem }} EmailCheck */

/**
 * @param {string} input
 * @returns {EmailCheck}
 */
export function checkEmail(input) {
  // Leerzeichen am Rand (z. B. von der Autokorrektur) und Grossbuchstaben spielen keine Rolle
  const email = String(input).trim().toLowerCase();
  if (email === '') return { ok: false, problem: 'empty' };
  if (email.length > MAX_LENGTH) return { ok: false, problem: 'format' };

  const parts = email.split('@');
  if (parts.length !== 2) return { ok: false, problem: 'format' };
  const [localPart, domain] = parts;
  if (localPart === '' || localPart.length > MAX_LOCAL_LENGTH) return { ok: false, problem: 'format' };
  if (!localPart.split('.').every((segment) => LOCAL_SEGMENT.test(segment))) return { ok: false, problem: 'format' };

  const labels = domain.split('.');
  if (labels.length < 2 || !labels.every((label) => DOMAIN_LABEL.test(label))) return { ok: false, problem: 'format' };
  if (!TOP_LEVEL.test(labels[labels.length - 1])) return { ok: false, problem: 'format' };

  return { ok: true, email };
}

export const EMAIL_ERRORS = {
  empty: 'Enter your email address.',
  format: 'Check your address. It should look like firstname.lastname@school.ch.',
};

/**
 * Passwort für ein neues Konto. Beim Anmelden zählt nur, ob es stimmt.
 * @param {string} password
 * @returns {string | null} Fehlertext oder null
 */
export function passwordProblem(password) {
  if (password.length < PASSWORD_MIN) return `Use at least ${PASSWORD_MIN} characters.`;
  if (password.length > PASSWORD_MAX) return `Use at most ${PASSWORD_MAX} characters.`;
  return null;
}
