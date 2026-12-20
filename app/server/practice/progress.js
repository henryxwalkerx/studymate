// Fortschritt einer Person in einem Modul, ganz aus dem Antwortprotokoll (answer) und dem Stand
// pro Frage (question_state). Die Regeln stehen in shared/progress.js. Dashboard und
// Fortschrittsseite bekommen dieselben Zahlen aus dieser einen Funktion.
import {
  addDays, daysBetween, objectiveStanding, overallPercent, percentDown, readiness, READINESS_ANSWERS, streakDays,
  weekOf, zurichDay,
} from '../../shared/progress.js';
import { STAGE_MASTERED } from '../../shared/practice-engine.js';

/** @typedef {import('node:sqlite').DatabaseSync} DatabaseSync */

/**
 * @typedef {object} ObjectiveProgress
 * @property {number} number
 * @property {number} questions aktive Fragen
 * @property {number} mastered davon gemeistert
 * @property {number} answered Antworten der Person zu diesem Ziel
 * @property {number} percent Anteil gemeisterter Fragen, abgerundet
 * @property {import('../../shared/progress.js').ObjectiveStatus} status
 * @property {number} added neue Fragen: nach der ersten Antwort zu diesem Ziel dazugekommen und noch
 *   unbeantwortet. Sie senken den Stand, bis sie gemeistert sind; die Oberfläche sagt das.
 * @property {number} revised geänderte Fragen: Optionen oder Lösung wurden geändert, nachdem die
 *   Person die alte Fassung beantwortet hatte; die neue Fassung beginnt wieder als neu.
 */

/**
 * @typedef {object} ModuleProgress
 * @property {string} today JJJJ-MM-TT in Zürich
 * @property {number} answered alle Antworten im Modul, auch Wiederholungen
 * @property {number} correct
 * @property {number | null} accuracy Anteil richtiger in Prozent, abgerundet; null ohne Antworten
 * @property {number} streak Tage in Folge, über alle Module
 * @property {boolean} streakToday heute schon geantwortet? (sonst reisst die Serie um Mitternacht)
 * @property {Array<{ day: string, active: boolean | null }>} streakWeek Tage mit Antworten, Mo–So, über alle Module; künftige null
 * @property {Array<{ day: string, count: number | null }>} week Antworten im Modul pro Tag, Mo–So
 * @property {ObjectiveProgress[]} objectives
 * @property {number} overall Overall progress in Prozent
 * @property {number} topicsMastered
 * @property {{ date: string, daysLeft: number } | null} test nächstes Prüfungsdatum
 * @property {import('../../shared/progress.js').Readiness} readiness
 */

/**
 * @param {DatabaseSync} db
 * @param {object} options
 * @param {string} options.userId
 * @param {string} options.number Modulnummer
 * @param {number} options.version Modulversion
 * @param {number[]} options.objectives Nummern aller Handlungsziele der Beschreibung
 * @param {string | null} options.examDate JJJJ-MM-TT
 * @param {Date} [options.now]
 * @returns {ModuleProgress}
 */
export function moduleProgress(db, { userId, number, version, objectives, examDate, now = new Date() }) {
  const today = zurichDay(now);

  // Aktive Fragen mit Stand und Erstellungszeit (wie questionCounts: nicht zurückgezogen,
  // geteilte und die eigenen aus Arbeitsblättern)
  const questions = db.prepare(`
    SELECT q.id, q.source_key, q.objective_number, q.created_at, s.stage
    FROM question q LEFT JOIN question_state s ON s.question_id = q.id AND s.user_id = ?
    WHERE q.module_number = ? AND q.module_version = ? AND q.retired_at IS NULL
      AND (q.owner_user_id IS NULL OR q.owner_user_id = ?)
  `).all(userId, number, version, userId);
  // Ältere Fassungen geänderter Fragen: saveQuestions zieht sie zurück und hängt «#<id>» an den
  // Schlüssel. Ob die Person eine davon beantwortet hat, entscheidet zwischen «neu» und «geändert».
  const olderVersions = db.prepare(`
    SELECT q.source_key, EXISTS (SELECT 1 FROM answer a WHERE a.user_id = ? AND a.question_id = q.id) AS answered
    FROM question q
    WHERE q.module_number = ? AND q.module_version = ? AND q.retired_at IS NOT NULL AND instr(q.source_key, '#') > 0
      AND (q.owner_user_id IS NULL OR q.owner_user_id = ?)
  `).all(userId, number, version, userId).map((row) => ({ key: String(row.source_key), answered: row.answered === 1 }));
  /** @param {string} key */
  const versionsOf = (key) => olderVersions.filter((older) => older.key.startsWith(`${key}#`));

  // Antworten im Modul pro Handlungsziel, auch auf zurückgezogene Fragen
  const perObjective = new Map(db.prepare(`
    SELECT q.objective_number, count(*) AS answered, sum(a.correct) AS correct, min(a.answered_at) AS first_at
    FROM answer a JOIN question q ON q.id = a.question_id
    WHERE a.user_id = ? AND q.module_number = ? AND q.module_version = ?
    GROUP BY q.objective_number
  `).all(userId, number, version).map((row) => [Number(row.objective_number), {
    answered: Number(row.answered), correct: Number(row.correct), firstAt: String(row.first_at),
  }]));

  const answeredIds = new Set(db.prepare(`
    SELECT DISTINCT a.question_id FROM answer a JOIN question q ON q.id = a.question_id
    WHERE a.user_id = ? AND q.module_number = ? AND q.module_version = ?
  `).all(userId, number, version).map((row) => Number(row.question_id)));

  const objectiveList = objectives.map((objective) => {
    const own = questions.filter((question) => Number(question.objective_number) === objective);
    const mastered = own.filter((question) => question.stage === STAGE_MASTERED).length;
    const log = perObjective.get(objective);
    const answered = log?.answered ?? 0;
    let added = 0;
    let revised = 0;
    for (const question of own) {
      if (answeredIds.has(Number(question.id))) continue;
      const older = versionsOf(String(question.source_key));
      // Geändert: Die Person kannte eine ältere Fassung, auch wenn sie damals zu einem anderen Ziel
      // gehörte. Neu: erst nach der ersten Antwort zu diesem Ziel erstellt und keine Änderung einer
      // Frage, die sie nie gesehen hat (das ändert für sie nichts).
      if (older.some((item) => item.answered)) revised++;
      else if (log && older.length === 0 && String(question.created_at) > log.firstAt) added++;
    }
    return {
      number: objective, questions: own.length, mastered, answered,
      ...objectiveStanding({ questions: own.length, mastered, answered }), added, revised,
    };
  });

  let answered = 0;
  let correct = 0;
  for (const log of perObjective.values()) {
    answered += log.answered;
    correct += log.correct;
  }

  // Letzte Antworten im Modul für die Test readiness, neueste zuerst
  const recent = db.prepare(`
    SELECT a.correct FROM answer a JOIN question q ON q.id = a.question_id
    WHERE a.user_id = ? AND q.module_number = ? AND q.module_version = ?
    ORDER BY a.answered_at DESC, a.id DESC LIMIT ?
  `).all(userId, number, version, READINESS_ANSWERS).map((row) => Number(row.correct));

  // Woche: Antworten ab dem Vortag des Montags (UTC) holen und nach Zürcher Tag zählen
  const week = weekOf(today, () => 0);
  const since = `${addDays(week[0].day, -1)}T00:00:00.000Z`;
  /** @type {Map<string, number>} */
  const perDay = new Map();
  for (const row of db.prepare(`
    SELECT a.answered_at FROM answer a JOIN question q ON q.id = a.question_id
    WHERE a.user_id = ? AND q.module_number = ? AND q.module_version = ? AND a.answered_at >= ?
  `).all(userId, number, version, since)) {
    const day = zurichDay(new Date(String(row.answered_at)));
    perDay.set(day, (perDay.get(day) ?? 0) + 1);
  }

  // Tage in Folge über alle Module. Die Zeitzone verschiebt immer um ganze Stunden, deshalb
  // genügt eine Zeile pro UTC-Stunde (z. B. «2026-10-29T22»).
  const days = new Set(db.prepare(`
    SELECT DISTINCT substr(answered_at, 1, 13) AS hour FROM answer WHERE user_id = ?
  `).all(userId).map((row) => zurichDay(new Date(`${row.hour}:00:00Z`))));

  const overall = overallPercent(objectiveList);
  const daysLeft = examDate ? daysBetween(today, examDate) : null;
  return {
    today,
    answered,
    correct,
    accuracy: answered > 0 ? percentDown(correct, answered) : null,
    streak: streakDays(days, today),
    streakToday: days.has(today),
    streakWeek: weekOf(today, (day) => (days.has(day) ? 1 : 0)).map(({ day, count }) => ({ day, active: count === null ? null : count > 0 })),
    week: weekOf(today, (day) => perDay.get(day) ?? 0),
    objectives: objectiveList,
    overall,
    topicsMastered: objectiveList.filter((item) => item.status === 'mastered').length,
    test: examDate && daysLeft !== null ? { date: examDate, daysLeft } : null,
    readiness: readiness({ daysLeft, answered, recent, overall }),
  };
}
