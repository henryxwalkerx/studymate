// Einstellungen von StudyMate aus der Umgebung. StudyMate lauscht nur an der Loopback-Adresse
// und nie auf den Ports 3000–3010, die Lernfluss für sich braucht.
import path from 'node:path';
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
 * @property {string} catalogFile lokaler Modulkatalog (bleibt bis zur Zustimmung in ../local/)
 * @property {string | undefined} aiApiKey Claude API (ANTHROPIC_API_KEY); ohne Key keine KI
 * @property {boolean} aiOff Notschalter «KI aus» (STUDYMATE_AI_OFF=1)
 * @property {boolean} mbkAiConsent schriftliche Zustimmung von ICT-Berufsbildung zur KI-Verarbeitung
 *   der Modulbeschreibungen liegt vor (STUDYMATE_MBK_AI_CONSENT=yes)
 * @property {number} aiDailyBudgetUsd Tagesbudget für alle KI-Aufrufe (STUDYMATE_AI_DAILY_BUDGET_USD, Standard 5)
 */

/** @param {string | undefined} value */
function readBudget(value) {
  if (value === undefined || value === '') return 5;
  const budget = Number(value);
  if (!Number.isFinite(budget) || budget < 0) throw new Error(`STUDYMATE_AI_DAILY_BUDGET_USD ist kein gültiger Betrag: ${value}`);
  return budget;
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
    catalogFile: path.resolve(env.STUDYMATE_CATALOG ?? path.join(LERNFLUSS_DIR, 'local', 'mbk', 'katalog-inf-2021.json')),
    aiApiKey: env.ANTHROPIC_API_KEY || undefined,
    aiOff: env.STUDYMATE_AI_OFF === '1',
    mbkAiConsent: env.STUDYMATE_MBK_AI_CONSENT === 'yes',
    aiDailyBudgetUsd: readBudget(env.STUDYMATE_AI_DAILY_BUDGET_USD),
  };
}
