// Limits gegen Missbrauch, wenn StudyMate im Netz steht. Alles im Speicher: Ein Neustart setzt zurück.
// - Token-Bucket pro IP und pro Session auf /api/*: Kurze Spitzen gehen durch, Dauerfeuer nicht. Das
//   Limit pro IP ist hoch, weil eine ganze Klasse hinter einer Schul-IP sitzt.
// - Neue Gäste pro IP und 24 Stunden (jeder Gast belegt 30 Tage lang Platz).
// - Passwort-Versuche pro Adresse: eng pro Adresse und IP, weiter über alle IPs. So sperrt niemand
//   ein fremdes Konto mit ein paar falschen Versuchen.
import { createHash } from 'node:crypto';

/** perSecond = Nachschub, burst = grösste Spitze */
export const IP_BUCKET = { burst: 1_200, perSecond: 20 };
export const SESSION_BUCKET = { burst: 120, perSecond: 3 };
export const GUESTS_PER_IP = { max: 300, windowMs: 24 * 60 * 60_000 };
export const PASSWORD_ATTEMPTS = { perIp: 10, total: 100, windowMs: 15 * 60_000 };
/** Höchstzahl gemerkter Schlüssel: Erfundene Cookies und Adressen füllen sonst den Speicher */
const MAX_KEYS = 50_000;

/**
 * Platz schaffen: Map behält die Reihenfolge, der erste Schlüssel ist am längsten unbenutzt.
 * @param {Map<string, unknown>} map
 */
function trim(map) {
  for (const key of map.keys()) {
    if (map.size <= MAX_KEYS) return;
    map.delete(key);
  }
}

/**
 * @param {{ burst: number, perSecond: number }} rule
 * @param {() => number} [now]
 */
export function createBucket({ burst, perSecond }, now = Date.now) {
  /** @type {Map<string, { tokens: number, at: number }>} */
  const buckets = new Map();
  return {
    /** @param {string} key @returns {boolean} false: zu viele Anfragen */
    take(key) {
      const at = now();
      const last = buckets.get(key);
      const tokens = last ? Math.min(burst, last.tokens + Math.max(0, at - last.at) / 1000 * perSecond) : burst;
      const ok = tokens >= 1;
      buckets.delete(key);
      buckets.set(key, { tokens: ok ? tokens - 1 : tokens, at });
      trim(buckets);
      return ok;
    },
  };
}

/**
 * Zählt Ereignisse pro Schlüssel in einem gleitenden Fenster.
 * @param {number} windowMs
 * @param {() => number} [now]
 */
export function createWindow(windowMs, now = Date.now) {
  /** @type {Map<string, number[]>} */
  const events = new Map();
  const recent = (/** @type {string} */ key) => (events.get(key) ?? []).filter((at) => now() - at < windowMs);
  return {
    count: (/** @type {string} */ key) => recent(key).length,
    /** @param {string} key */
    add(key) {
      const times = [...recent(key), now()];
      events.delete(key);
      events.set(key, times);
      trim(events);
    },
    /** Letztes Ereignis zurücknehmen @param {string} key */
    undo(key) {
      const times = recent(key).slice(0, -1);
      if (times.length) events.set(key, times);
      else events.delete(key);
    },
    clear: (/** @type {string} */ key) => void events.delete(key),
    /** @param {(key: string) => boolean} matches */
    clearWhere(matches) {
      for (const key of events.keys()) if (matches(key)) events.delete(key);
    },
  };
}

/**
 * Limits für /api/* (nur mit öffentlicher Adresse aktiv, siehe server.js).
 * @param {() => number} [now]
 */
export function createApiLimits(now = Date.now) {
  const perIp = createBucket(IP_BUCKET, now);
  const perSession = createBucket(SESSION_BUCKET, now);
  const guests = createWindow(GUESTS_PER_IP.windowMs, now);
  return {
    /**
     * @param {{ ip: string, cookie: string | undefined, pathname: string, method: string | undefined }} request
     * @returns {boolean} false: ablehnen (429)
     */
    allow({ ip, cookie, pathname, method }) {
      if (!perIp.take(ip)) return false;
      const token = /(?:^|;\s*)(?:__Secure-)?better-auth\.session_token=([^;]+)/.exec(cookie ?? '')?.[1];
      // Nur als Hash merken: Das Token selbst liegt nirgends ausser im Cookie und in der Datenbank
      if (token && !perSession.take(createHash('sha256').update(token).digest('base64url'))) return false;
      if (method === 'POST' && pathname === '/api/auth/sign-in/anonymous') {
        if (guests.count(ip) >= GUESTS_PER_IP.max) return false;
        guests.add(ip);
      }
      return true;
    },
  };
}

/**
 * Passwort-Versuche pro Adresse. begin() zählt vor der Prüfung (gleichzeitige Versuche kommen so
 * nicht durch), succeeded() nimmt den Versuch zurück.
 * @param {() => number} [now]
 */
export function createPasswordLimit(now = Date.now) {
  const perPair = createWindow(PASSWORD_ATTEMPTS.windowMs, now);
  const perAddress = createWindow(PASSWORD_ATTEMPTS.windowMs, now);
  const pair = (/** @type {string} */ email, /** @type {string} */ ip) => `${ip} ${email}`;
  return {
    /** @param {string} email @param {string} ip @returns {boolean} false: zu viele Versuche */
    begin(email, ip) {
      if (perPair.count(pair(email, ip)) >= PASSWORD_ATTEMPTS.perIp || perAddress.count(email) >= PASSWORD_ATTEMPTS.total) return false;
      perPair.add(pair(email, ip));
      perAddress.add(email);
      return true;
    },
    /** @param {string} email @param {string} ip */
    succeeded(email, ip) {
      perPair.clear(pair(email, ip));
      perAddress.undo(email);
    },
    /** Neues Passwort gesetzt: Die Fehlversuche mit dem alten zählen nicht mehr @param {string} email */
    reset(email) {
      perAddress.clear(email);
      perPair.clearWhere((key) => key.endsWith(` ${email}`));
    },
  };
}
