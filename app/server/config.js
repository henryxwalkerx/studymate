// Einstellungen von StudyMate aus der Umgebung. StudyMate lauscht nur an der Loopback-Adresse
// und nie auf den Ports 3000–3010, die Lernfluss für sich braucht.
import path from 'node:path';
import { checkEmail } from '../shared/email.js';
import { APP_DIR, LERNFLUSS_DIR } from './protect-lernfluss.js';

export const DEFAULT_PORT = 4100;
export const DEFAULT_HOST = '127.0.0.1';
const LERNFLUSS_PORTS = { first: 3000, last: 3010 };
const LOOPBACK_HOSTS = ['127.0.0.1', '::1', 'localhost'];

/**
 * @typedef {object} Config
 * @property {number} port 0 = freier Port (nur für Tests)
 * @property {string} host
 * @property {'development' | 'production'} mode
 * @property {string} dbFile
 * @property {string} uploadsDir Ablage der Arbeitsblätter (Standard: neben der Datenbank)
 * @property {string} secretFile Ablage des Entwicklungs-Secrets
 * @property {string | undefined} authSecret aus BETTER_AUTH_SECRET
 * @property {string | undefined} devOutbox Datei, in die der Entwicklungs-Mailer Links zusätzlich schreibt (Tests)
 * @property {string | null} publicUrl öffentliche Adresse hinter einem Proxy, z. B. https://studymate.example; null = nur lokal
 * @property {string | null} proxyIpHeader Header, in dem der eigene Proxy die Adresse des Clients meldet
 * @property {import('./mailer.js').SmtpSettings | null} smtp Mailanbieter (STUDYMATE_SMTP_*); null = keine Mails
 * @property {string} catalogFile lokaler Modulkatalog (bleibt bis zur Zustimmung in ../local/)
 * @property {string | undefined} aiApiKey Claude API (ANTHROPIC_API_KEY); ohne Key keine KI
 * @property {boolean} aiOff Notschalter «KI aus» (STUDYMATE_AI_OFF=1)
 * @property {boolean} mbkAiConsent schriftliche Zustimmung von ICT-Berufsbildung zur KI-Verarbeitung
 *   der Modulbeschreibungen liegt vor (STUDYMATE_MBK_AI_CONSENT=yes)
 * @property {boolean} aiModuleExercises Modulfragen per KI schreiben lassen (STUDYMATE_AI_MODULE_EXERCISES=1);
 *   Standard aus: Alle Module haben feste Fragen, die KI liest nur eigene Arbeitsblätter
 * @property {number} aiDailyBudgetUsd Tagesbudget für alle KI-Aufrufe (STUDYMATE_AI_DAILY_BUDGET_USD, Standard 5)
 */

/** @param {string | undefined} value */
function readBudget(value) {
  if (value === undefined || value === '') return 5;
  const budget = Number(value);
  if (!Number.isFinite(budget) || budget < 0) throw new Error(`STUDYMATE_AI_DAILY_BUDGET_USD ist kein gültiger Betrag: ${value}`);
  return budget;
}

/** Header für die Client-IP: Cloudflare (Tunnel), nginx, Caddy */
const PROXY_IP_HEADERS = ['cf-connecting-ip', 'x-real-ip', 'x-forwarded-for'];

/**
 * Öffentliche Adresse: StudyMate lauscht weiter nur lokal, davor steht ein Proxy mit HTTPS.
 * Ohne den Header für die Client-IP teilten sich alle Besucher ein Anmelde-Limit, darum ist er Pflicht.
 * @param {Record<string, string | undefined>} env
 * @param {'development' | 'production'} mode
 * @returns {{ publicUrl: string | null, proxyIpHeader: string | null }}
 */
function readPublicAddress(env, mode) {
  const value = env.STUDYMATE_PUBLIC_URL?.trim();
  const header = env.STUDYMATE_PROXY_IP_HEADER?.trim().toLowerCase();
  if (!value) {
    if (header) throw new Error('STUDYMATE_PROXY_IP_HEADER gilt nur zusammen mit STUDYMATE_PUBLIC_URL.');
    return { publicUrl: null, proxyIpHeader: null };
  }
  const url = URL.parse(value);
  if (!url || url.protocol !== 'https:' || url.href !== `${url.origin}/`) {
    throw new Error('STUDYMATE_PUBLIC_URL ist eine https-Adresse ohne Pfad, z. B. https://studymate.example.');
  }
  if (mode !== 'production') throw new Error('STUDYMATE_PUBLIC_URL braucht STUDYMATE_MODE=production.');
  if (!header || !PROXY_IP_HEADERS.includes(header)) {
    throw new Error(`STUDYMATE_PUBLIC_URL braucht STUDYMATE_PROXY_IP_HEADER (${PROXY_IP_HEADERS.join(', ')}).`);
  }
  return { publicUrl: url.origin, proxyIpHeader: header };
}

/**
 * Mailanbieter: ganz oder gar nicht. Halbe Angaben brechen den Start ab, statt still keine Mails
 * zu verschicken. Fehlermeldungen nennen nur Namen, nie Werte.
 * @param {Record<string, string | undefined>} env
 * @returns {import('./mailer.js').SmtpSettings | null}
 */
function readSmtp(env) {
  const host = env.STUDYMATE_SMTP_HOST?.trim();
  const user = env.STUDYMATE_SMTP_USER?.trim();
  const pass = env.STUDYMATE_SMTP_PASS?.trim();
  const sender = env.STUDYMATE_SMTP_FROM?.trim();
  if (!host && !user && !pass && !sender) return null;
  if (!host || !user || !pass) {
    const missing = Object.entries({ STUDYMATE_SMTP_HOST: host, STUDYMATE_SMTP_USER: user, STUDYMATE_SMTP_PASS: pass })
      .filter(([, value]) => !value).map(([name]) => name);
    throw new Error(`Für den Mailversand fehlt noch: ${missing.join(', ')}.`);
  }
  const port = Number(env.STUDYMATE_SMTP_PORT || 465);
  if (!Number.isInteger(port) || port < 1 || port > 65_535) throw new Error('STUDYMATE_SMTP_PORT ist kein gültiger Port.');
  const from = sender || user;
  if (!checkEmail(from).ok) throw new Error('STUDYMATE_SMTP_FROM (sonst STUDYMATE_SMTP_USER) ist keine gültige Absenderadresse.');
  return { host, port, user, pass, from };
}

/**
 * Liest die Einstellungen und prüft sie.
 * @param {Record<string, string | undefined>} env
 * @returns {Config}
 */
export function readConfig(env) {
  const port = env.STUDYMATE_PORT === undefined ? DEFAULT_PORT : Number(env.STUDYMATE_PORT);
  if (!Number.isInteger(port) || port < 0 || port > 65_535) {
    throw new Error(`STUDYMATE_PORT ist kein gültiger Port: ${env.STUDYMATE_PORT}`);
  }
  if (port >= LERNFLUSS_PORTS.first && port <= LERNFLUSS_PORTS.last) {
    throw new Error(`Port ${port} gehört Lernfluss (${LERNFLUSS_PORTS.first}–${LERNFLUSS_PORTS.last}). Bitte einen anderen wählen.`);
  }
  const host = env.STUDYMATE_HOST ?? DEFAULT_HOST;
  if (!LOOPBACK_HOSTS.includes(host)) {
    throw new Error(`StudyMate lauscht vorerst nur lokal (${LOOPBACK_HOSTS.join(', ')}), nicht an ${host}.`);
  }
  // Nur genau diese Werte: Ein Tippfehler («Production») liefe sonst still im Entwicklungsmodus
  // (Anmeldelinks im Terminal, Secret automatisch)
  if (env.STUDYMATE_MODE !== undefined && env.STUDYMATE_MODE !== '' && !['development', 'production'].includes(env.STUDYMATE_MODE)) {
    throw new Error(`STUDYMATE_MODE ist «development» oder «production», nicht «${env.STUDYMATE_MODE}».`);
  }
  const mode = env.STUDYMATE_MODE === 'production' ? 'production' : 'development';
  const dbFile = path.resolve(env.STUDYMATE_DB ?? path.join(APP_DIR, 'var', 'studymate.db'));
  return {
    port,
    host,
    mode,
    dbFile,
    uploadsDir: path.resolve(env.STUDYMATE_UPLOADS ?? path.join(path.dirname(dbFile), 'uploads')),
    secretFile: path.join(APP_DIR, 'var', 'auth-secret'),
    authSecret: env.BETTER_AUTH_SECRET,
    devOutbox: env.STUDYMATE_DEV_OUTBOX ? path.resolve(env.STUDYMATE_DEV_OUTBOX) : undefined,
    ...readPublicAddress(env, mode),
    smtp: readSmtp(env),
    catalogFile: path.resolve(env.STUDYMATE_CATALOG ?? path.join(LERNFLUSS_DIR, 'local', 'mbk', 'katalog-inf-2021.json')),
    aiApiKey: env.ANTHROPIC_API_KEY || undefined,
    aiOff: env.STUDYMATE_AI_OFF === '1',
    mbkAiConsent: env.STUDYMATE_MBK_AI_CONSENT === 'yes',
    aiModuleExercises: env.STUDYMATE_AI_MODULE_EXERCISES === '1',
    aiDailyBudgetUsd: readBudget(env.STUDYMATE_AI_DAILY_BUDGET_USD),
  };
}
