// Versand der Anmeldelinks und der Links zum Zurücksetzen des Passworts. In der Entwicklung
// verschickt StudyMate keine Mails: Der Link erscheint im Terminal und, für automatische Tests,
// zusätzlich in einer Outbox-Datei. Mit den Angaben STUDYMATE_SMTP_* gehen echte Mails über
// einen Mailanbieter; der Betriebsmodus startet nur damit.
import fs from 'node:fs';
import nodemailer from 'nodemailer';
import { LINK_VALID_SECONDS, RESET_VALID_SECONDS } from './auth.js';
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

/** Höchstens so viele Mails in 24 Stunden (Gmail sperrt ein Konto ab rund 500 am Tag) */
export const MAILS_PER_DAY = 300;
const DAY_MS = 24 * 60 * 60_000;

/**
 * @typedef {object} SmtpSettings
 * @property {string} host
 * @property {number} port 465 = TLS von Anfang an; andere Ports nur mit STARTTLS
 * @property {string} user
 * @property {string} pass
 * @property {string} from Absenderadresse
 */

/**
 * Verbindung zum Mailanbieter: immer verschlüsselt, mit kurzen Fristen.
 * @param {SmtpSettings} smtp
 */
export function smtpOptions({ host, port, user, pass }) {
  return {
    host,
    port,
    secure: port === 465,
    requireTLS: port !== 465,
    auth: { user, pass },
    connectionTimeout: 10_000,
    greetingTimeout: 10_000,
    socketTimeout: 20_000,
    disableFileAccess: true,
    disableUrlAccess: true,
  };
}

/**
 * Fehler des Mailanbieters ohne Adresse und Link: Seine Antworten zitieren oft die Empfängerin.
 * @param {unknown} error
 */
function mailError(error) {
  const { code, responseCode } = /** @type {{ code?: unknown, responseCode?: unknown }} */ (error ?? {});
  const details = [code, responseCode].filter((value) => typeof value === 'string' || typeof value === 'number');
  return new Error(`Mailversand gescheitert (${details.join(', ') || 'unbekannter Fehler'})`);
}

/**
 * @param {{ intro: string, action: string, url: string, minutes: number }} content
 */
function mailBody({ intro, action, url, minutes }) {
  const footer = `The link works once and for ${minutes} minutes. If you didn't ask for this, you can ignore this email.`;
  const href = url.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
  return {
    text: `${intro}\n\n${url}\n\n${footer}\n\nStudyMate\n`,
    html: `<p>${intro}</p><p><a href="${href}">${action}</a></p><p>${footer}</p><p>StudyMate</p>`,
  };
}

/**
 * Echter Versand über SMTP. Schreibt nie einen Link oder eine Adresse ins Log.
 * @param {SmtpSettings} smtp
 * @param {{ transport?: { sendMail: (mail: import('nodemailer').SendMailOptions) => Promise<unknown>, verify: () => Promise<unknown> },
 *   now?: () => number }} [options] für Tests
 * @returns {Mailer & { verify: () => Promise<void> }}
 */
export function createSmtpMailer(smtp, { transport = nodemailer.createTransport(smtpOptions(smtp)), now = Date.now } = {}) {
  /** @type {number[]} Zeitpunkte der Mails der letzten 24 Stunden (im Speicher) */
  let sentAt = [];

  /**
   * @param {string} email
   * @param {string} subject
   * @param {{ text: string, html: string }} body
   */
  const send = async (email, subject, body) => {
    const time = now();
    sentAt = sentAt.filter((at) => time - at < DAY_MS);
    if (sentAt.length >= MAILS_PER_DAY) throw new Error(`Mailversand gestoppt: ${MAILS_PER_DAY} Mails in 24 Stunden erreicht`);
    // Zählt auch, wenn der Versand scheitert: Der Anbieter zählt Versuche mit
    sentAt.push(time);
    try {
      // Adressen als Objekt: So liest nodemailer sie nie als Liste mehrerer Empfänger
      await transport.sendMail({ from: { name: 'StudyMate', address: smtp.from }, to: { name: '', address: email }, subject, ...body });
    } catch (error) {
      throw mailError(error);
    }
  };

  return {
    delivery: 'email',
    sendSignInLink: ({ email, url }) => send(email, 'Sign in to StudyMate', mailBody({
      intro: 'Use this link to sign in to StudyMate:', action: 'Sign in', url, minutes: LINK_VALID_SECONDS / 60,
    })),
    sendPasswordResetLink: ({ email, url }) => send(email, 'Choose a new StudyMate password', mailBody({
      intro: 'Use this link to choose a new password for StudyMate:', action: 'Choose a new password', url, minutes: RESET_VALID_SECONDS / 60,
    })),
    async verify() {
      try {
        await transport.verify();
      } catch (error) {
        throw mailError(error);
      }
    },
  };
}
