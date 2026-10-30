// Fortschritt aus dem Antwortprotokoll, nach den Lernregeln F10:
// - Stand pro Handlungsziel = Anteil seiner aktiven Fragen auf Stufe 2 (gemeistert).
//   not started: noch keine Antwort; in progress: ab der ersten Antwort; mastered: ab 80 %.
// - Overall progress = Mittelwert der Stände aller Handlungsziele. Ziele ohne Fragen zählen mit 0 %:
//   Was sich nicht üben lässt, ist auch nicht gemeistert.
// - Topics mastered = Anzahl Handlungsziele mit «mastered».
// - Test readiness = Overall progress × Anteil richtiger unter den letzten 20 Antworten, nur mit
//   Prüfungsdatum (heute oder später) und mindestens 20 Antworten im Modul.
// - Tage in Folge = Tage mit mindestens einer Antwort, über alle Module, Kalender Europe/Zurich.
// Alle Prozente sind abgerundet: 100 % erst, wenn wirklich alles gemeistert ist, und «mastered»
// passt immer zur Zahl daneben (79,5 % erscheint als 79 %, nicht als 80 %).
// Reine Funktionen ohne Datenbank; die Uhr kommt von aussen (Tests mit fester Zeit). Server und
// Browser rechnen gleich.

export const TIME_ZONE = 'Europe/Zurich';
/** Ab diesem Anteil gemeisterter Fragen (in Prozent) gilt ein Handlungsziel als gemeistert */
export const MASTERED_PERCENT = 80;
/** Test readiness nutzt genau so viele letzte Antworten und erscheint erst ab so vielen */
export const READINESS_ANSWERS = 20;

const DAY_MS = 24 * 60 * 60_000;
const dayParts = new Intl.DateTimeFormat('en-CA', { timeZone: TIME_ZONE, year: 'numeric', month: '2-digit', day: '2-digit' });

/**
 * Kalendertag in Zürich (JJJJ-MM-TT) eines Zeitpunkts.
 * @param {Date} date
 */
export function zurichDay(date) {
  /** @type {Record<string, string>} */
  const parts = {};
  for (const part of dayParts.formatToParts(date)) parts[part.type] = part.value;
  return `${parts.year}-${parts.month}-${parts.day}`;
}

/**
 * Tag plus n Tage. Gerechnet wird mit Kalendertagen in UTC: Die Zeitumstellung verschiebt nichts.
 * @param {string} day JJJJ-MM-TT
 * @param {number} n
 */
export function addDays(day, n) {
  return new Date(Date.parse(`${day}T00:00:00Z`) + n * DAY_MS).toISOString().slice(0, 10);
}

/**
 * Kalendertage von from bis to (negativ, wenn to früher ist).
 * @param {string} from JJJJ-MM-TT
 * @param {string} to JJJJ-MM-TT
 */
export function daysBetween(from, to) {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY_MS);
}

/**
 * Prozent, abgerundet: part / whole × 100. Ganzzahlig gerechnet, damit z. B. 29 von 100 nicht
 * durch Rundungsfehler als 28 % erscheint.
 * @param {number} part
 * @param {number} whole
 */
export function percentDown(part, whole) {
  return whole > 0 ? Math.floor((part * 100) / whole) : 0;
}

/**
 * Tage in Folge bis heute. Ohne Antwort heute zählt die Serie bis gestern: Sie reisst erst, wenn
 * ein ganzer Tag ohne Antwort vorbei ist.
 * @param {Set<string>} days Tage mit mindestens einer Antwort (JJJJ-MM-TT, Zürich)
 * @param {string} today JJJJ-MM-TT, Zürich
 */
export function streakDays(days, today) {
  let day = days.has(today) ? today : addDays(today, -1);
  let count = 0;
  while (days.has(day)) {
    count++;
    day = addDays(day, -1);
  }
  return count;
}

/**
 * Die Woche von heute, Montag bis Sonntag. Künftige Tage haben noch keinen Wert (null), nicht 0.
 * @param {string} today JJJJ-MM-TT, Zürich
 * @param {(day: string) => number} countOf Antworten an einem Tag
 * @returns {Array<{ day: string, count: number | null }>}
 */
export function weekOf(today, countOf) {
  // getUTCDay: 0 = Sonntag; hier 0 = Montag
  const sinceMonday = (new Date(`${today}T00:00:00Z`).getUTCDay() + 6) % 7;
  const monday = addDays(today, -sinceMonday);
  return Array.from({ length: 7 }, (_, index) => {
    const day = addDays(monday, index);
    return { day, count: day > today ? null : countOf(day) };
  });
}

/** @typedef {'no_questions' | 'not_started' | 'in_progress' | 'mastered'} ObjectiveStatus */

/**
 * Stand eines Handlungsziels.
 * @param {{ questions: number, mastered: number, answered: number }} counts questions: aktive
 *   Fragen; mastered: davon gemeistert; answered: Antworten der Person zu diesem Ziel (auch auf
 *   inzwischen zurückgezogene Fragen)
 * @returns {{ percent: number, status: ObjectiveStatus }}
 */
export function objectiveStanding({ questions, mastered, answered }) {
  const percent = percentDown(mastered, questions);
  if (questions === 0) return { percent, status: 'no_questions' };
  if (answered === 0) return { percent, status: 'not_started' };
  // Ganzzahlig verglichen: genau 80 % ist gemeistert, 79,9 % nicht
  return { percent, status: mastered * 100 >= MASTERED_PERCENT * questions ? 'mastered' : 'in_progress' };
}

/**
 * Overall progress: Mittelwert der genauen Anteile aller Handlungsziele, abgerundet.
 * @param {Array<{ questions: number, mastered: number }>} objectives alle Ziele des Moduls
 */
export function overallPercent(objectives) {
  if (objectives.length === 0) return 0;
  const sum = objectives.reduce((total, item) => total + (item.questions > 0 ? (item.mastered * 100) / item.questions : 0), 0);
  // Kleiner Zuschlag gegen Rundungsfehler der Division (z. B. 3 × 33,33… = 99,99…)
  return Math.floor(sum / objectives.length + 1e-9);
}

/**
 * @typedef {object} Readiness
 * @property {'no_date' | 'passed' | 'too_few_answers' | 'ready'} state
 * @property {number} answered Antworten im Modul bisher
 * @property {number | null} recentCorrect richtige unter den letzten READINESS_ANSWERS (nur bei ready)
 * @property {number | null} percent Overall progress × Anteil richtiger, abgerundet (nur bei ready)
 */

/**
 * Test readiness. Gerechnet mit dem angezeigten (abgerundeten) Overall progress, damit die Formel
 * auf der Seite genau aufgeht.
 * @param {object} input
 * @param {number | null} input.daysLeft Tage bis zum Prüfungsdatum (null ohne Datum)
 * @param {number} input.answered Antworten im Modul
 * @param {number[]} input.recent correct (0/1) der letzten Antworten im Modul, neueste zuerst
 * @param {number} input.overall Overall progress in Prozent
 * @returns {Readiness}
 */
export function readiness({ daysLeft, answered, recent, overall }) {
  const none = { answered, recentCorrect: null, percent: null };
  if (daysLeft === null) return { state: 'no_date', ...none };
  if (daysLeft < 0) return { state: 'passed', ...none };
  if (answered < READINESS_ANSWERS || recent.length < READINESS_ANSWERS) return { state: 'too_few_answers', ...none };
  const recentCorrect = recent.slice(0, READINESS_ANSWERS).filter((correct) => correct === 1).length;
  return { state: 'ready', answered, recentCorrect, percent: Math.floor((overall * recentCorrect) / READINESS_ANSWERS) };
}
