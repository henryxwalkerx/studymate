// Geheimnis für die Anmeldung (signiert die Session-Cookies). Im Betrieb kommt es zwingend aus
// BETTER_AUTH_SECRET. In der Entwicklung erzeugt StudyMate einmalig ein zufälliges und legt es
// in var/ ab (nur für dich lesbar, nie im Repository).
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { assertOutsideRealData } from './protect-lernfluss.js';

const MIN_LENGTH = 32;

/**
 * @param {{ mode: 'development' | 'production', authSecret: string | undefined, secretFile: string }} config
 * @returns {string}
 */
export function loadAuthSecret({ mode, authSecret, secretFile }) {
  if (authSecret !== undefined) {
    if (authSecret.length < MIN_LENGTH) throw new Error(`BETTER_AUTH_SECRET ist kürzer als ${MIN_LENGTH} Zeichen.`);
    return authSecret;
  }
  if (mode === 'production') throw new Error('BETTER_AUTH_SECRET fehlt. Im Betrieb startet StudyMate ohne Secret nicht.');

  assertOutsideRealData(secretFile);
  try {
    const stored = fs.readFileSync(secretFile, 'utf8').trim();
    if (stored.length >= MIN_LENGTH) return stored;
  } catch {
    // noch keines vorhanden
  }
  const secret = randomBytes(32).toString('base64url');
  fs.mkdirSync(path.dirname(secretFile), { recursive: true });
  fs.writeFileSync(secretFile, `${secret}\n`, { mode: 0o600 });
  return secret;
}
