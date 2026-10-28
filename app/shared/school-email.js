// Prüft, ob eine Adresse eine Schul-E-Mail ist. Läuft im Browser und auf dem Server:
// Ab der echten Anmeldung muss der Server genau dieselbe Regel anwenden, weil man den
// Browser umgehen kann. Regel und Texte wie im StudyMate-Entwurf (school-email.ts).

export const SCHOOL_EMAIL_DOMAIN = 'stu.gbchur.ch';

/** @typedef {'empty' | 'domain' | 'format'} SchoolEmailProblem */
/** @typedef {{ ok: true, email: string } | { ok: false, problem: SchoolEmailProblem }} SchoolEmailCheck */

// Teil vor dem @: keine Leerzeichen, kein weiteres @, Punkte nur zwischen Zeichen
const LOCAL_PART = /^[^\s@.]+(\.[^\s@.]+)*$/;

/**
 * @param {string} input
 * @returns {SchoolEmailCheck}
 */
export function checkSchoolEmail(input) {
  // Leerzeichen am Rand (z. B. von der Autokorrektur) und Grossbuchstaben spielen keine Rolle
  const email = input.trim().toLowerCase();
  if (email === '') return { ok: false, problem: 'empty' };

  const suffix = `@${SCHOOL_EMAIL_DOMAIN}`;
  if (!email.endsWith(suffix)) return { ok: false, problem: 'domain' };

  const localPart = email.slice(0, -suffix.length);
  if (!LOCAL_PART.test(localPart)) return { ok: false, problem: 'format' };

  return { ok: true, email };
}

/** Fehlertexte; jede Meldung nennt genau die Domain, die akzeptiert wird. */
export const SCHOOL_EMAIL_ERRORS = {
  empty: `Enter your school email address. It ends in @${SCHOOL_EMAIL_DOMAIN}.`,
  domain: `Only school addresses ending in @${SCHOOL_EMAIL_DOMAIN} can sign in.`,
  format: `Check your address. It should look like firstname.lastname@${SCHOOL_EMAIL_DOMAIN}.`,
};
