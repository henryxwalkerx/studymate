// Versand der Anmeldelinks und der Links zum Zurücksetzen des Passworts. In der Entwicklung
// verschickt StudyMate keine Mails: Der Link erscheint im Terminal und, für automatische Tests,
// zusätzlich in einer Outbox-Datei.
// Den echten Versand (SMTP mit eigener Absenderdomain) bringt der Schritt «Betrieb im Netz»;
// bis dahin startet der Betriebsmodus gar nicht erst.
import fs from 'node:fs';
import { assertOutsideRealData } from './protect-lernfluss.js';

/**
 * @typedef {object} Mailer
 * @property {'terminal' | 'email'} delivery wie die Oberfläche den Versand beschreiben muss
 * @property {(message: { email: string, url: string }) => Promise<void>} sendSignInLink
 * @property {(message: { email: string, url: string }) => Promise<void>} sendPasswordResetLink
 */

/**
 * @param {{ outboxFile?: string, log?: (text: string) => void }} [options]
 * @returns {Mailer}
 */
export function createDevMailer({ outboxFile, log = (text) => console.log(text) } = {}) {
  if (outboxFile) assertOutsideRealData(outboxFile);
  return {
    delivery: 'terminal',
    async sendSignInLink({ email, url }) {
      log(`\n  ✉  Anmeldelink für ${email} (Entwicklung, es wurde keine Mail verschickt):\n     ${url}\n`);
      if (outboxFile) {
        fs.appendFileSync(outboxFile, `${JSON.stringify({ email, url, at: new Date().toISOString() })}\n`, { mode: 0o600 });
      }
    },
    async sendPasswordResetLink({ email, url }) {
      log(`\n  ✉  Link zum Zurücksetzen des Passworts für ${email} (Entwicklung, es wurde keine Mail verschickt):\n     ${url}\n`);
      if (outboxFile) {
        fs.appendFileSync(outboxFile, `${JSON.stringify({ kind: 'reset', email, url, at: new Date().toISOString() })}\n`, { mode: 0o600 });
      }
    },
  };
}
