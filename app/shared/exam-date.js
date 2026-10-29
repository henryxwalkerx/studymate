// Prüfungsdatum: echtes Kalenderdatum (JJJJ-MM-TT), höchstens ein Jahr zurück (eine eben
// geschriebene Prüfung bleibt gültig) und höchstens drei Jahre voraus.
// Server und Browser rechnen gleich, in UTC-Tagen.
const DAY_MS = 24 * 60 * 60_000;
const PAST_DAYS = 366;
const FUTURE_DAYS = 3 * 366;

/** @param {number} ms */
const isoDay = (ms) => new Date(ms).toISOString().slice(0, 10);

/**
 * Erlaubter Bereich als JJJJ-MM-TT (min/max des Datumsfelds, Prüfung im Server).
 * @param {Date} [now]
 */
export function examDateRange(now = new Date()) {
  const today = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  return { min: isoDay(today - PAST_DAYS * DAY_MS), max: isoDay(today + FUTURE_DAYS * DAY_MS) };
}

/**
 * @param {unknown} value
 * @param {Date} [now]
 */
export function isValidExamDate(value, now = new Date()) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  if (Number.isNaN(date.getTime()) || isoDay(date.getTime()) !== value) return false;
  const { min, max } = examDateRange(now);
  return value >= min && value <= max;
}
