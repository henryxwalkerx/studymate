// Prüft, ob eine Adresse eine Schul-E-Mail ist. Läuft im Browser und auf dem Server (Better-Auth-
// Hooks): Beide wenden genau dieselbe Regel an, weil man den Browser umgehen kann.
// Die Regel ist eine Positivliste: Schuladressen haben die Form vorname.nachname, also nur
// ASCII-Buchstaben, Ziffern, Punkt, Binde- und Unterstrich. Alles andere (Umlaute, Kommas,
// Sonder-, Steuer- und unsichtbare Zeichen, «+»-Aliase, Homoglyphen) gilt als Formatfehler.

export const SCHOOL_EMAIL_DOMAIN = 'stu.gbchur.ch';
const MAX_LENGTH = 254;
const MAX_LOCAL_LENGTH = 64;

/** @typedef {'empty' | 'domain' | 'format'} SchoolEmailProblem */
/** @typedef {{ ok: true, email: string } | { ok: false, problem: SchoolEmailProblem }} SchoolEmailCheck */

// Teil vor dem @: Segmente aus [a-z0-9_-], getrennt durch einzelne Punkte, nicht am Rand
const LOCAL_SEGMENT = /^[a-z0-9_-]+$/;

/**
 * @param {string} input
 * @returns {SchoolEmailCheck}
 */
export function checkSchoolEmail(input) {
  // Leerzeichen am Rand (z. B. von der Autokorrektur) und Grossbuchstaben spielen keine Rolle
  const email = String(input).trim().toLowerCase();
  if (email === '') return { ok: false, problem: 'empty' };
  // Länge zuerst prüfen: schützt auch vor sehr langen Eingaben
  if (email.length > MAX_LENGTH) return { ok: false, problem: 'format' };

  const suffix = `@${SCHOOL_EMAIL_DOMAIN}`;
  if (!email.endsWith(suffix)) return { ok: false, problem: 'domain' };

  const localPart = email.slice(0, -suffix.length);
  if (localPart === '' || localPart.length > MAX_LOCAL_LENGTH) return { ok: false, problem: 'format' };
  if (!localPart.split('.').every((segment) => LOCAL_SEGMENT.test(segment))) return { ok: false, problem: 'format' };

  return { ok: true, email };
}

/** Fehlertexte; jede Meldung nennt genau die Domain, die akzeptiert wird. */
export const SCHOOL_EMAIL_ERRORS = {
  empty: `Enter your school email address. It ends in @${SCHOOL_EMAIL_DOMAIN}.`,
  domain: `Only school addresses ending in @${SCHOOL_EMAIL_DOMAIN} can sign in.`,
  format: `Check your address. It should look like firstname.lastname@${SCHOOL_EMAIL_DOMAIN}.`,
};
