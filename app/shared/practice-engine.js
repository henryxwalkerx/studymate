// Lern-Engine fürs Üben: welche Fragen in eine Runde kommen, wann eine falsche Antwort
// wiederkommt und wie sich die Stufe einer Frage ändert. Übernommen aus Lernfluss
// (public/js/views/learn.js: pickRoundCards, promoteIfEarned, record; shuffle aus core.js),
// angepasst an die Lernregeln F10:
// - Rundengrösse 10.
// - Stufe 1 → 2 erst in einer späteren Runde: gemeistert nach zwei richtigen Antworten in
//   verschiedenen Runden.
// - Eine falsche Antwort stuft eine Stufe zurück (Lernfluss stuft nie zurück).
// - Neu gegenüber Lernfluss: Gemeisterte Fragen kommen zur Auffrischung wieder, sobald sie
//   REVIEW_AFTER_MS lang nicht mehr beantwortet wurden (höchstens REVIEW_SLOTS pro Runde, solange es
//   Neues zu lernen gibt). So greift die Rückstufung auch dort, und «gemeistert» bleibt aktuell.
// Lernfluss kennt nur eine Sitzung im Browser. StudyMate speichert dauerhaft und nimmt als
// Sitzung die letzten SESSION_WINDOW_MS: Nur Fehler aus diesem Zeitraum ordnen die Runde, und nur
// eine dort eben gesehene Lösung sperrt den Aufstieg. So verdrängen alte Fehler keine neuen Fragen.
// Reine Funktionen ohne Datenbank und ohne Oberfläche; der Zufall ist austauschbar (Tests).

export const ROUND_SIZE = 10;
/** Höchstens so viele «vertraute» Fragen pro Runde (Anteil), wie in Lernfluss */
export const FAMILIAR_SHARE = 0.6;
/** Mindestens so viele andere Antworten zwischen einem Fehler und Wiederholung bzw. Aufstieg */
export const RETRY_GAP = 2;
/** Was als eine Lernsitzung gilt (Fehler für die Reihenfolge, Sperre «Lösung eben gesehen») */
export const SESSION_WINDOW_MS = 12 * 60 * 60_000;
/** Gemeisterte Fragen kommen nach so langer Zeit ohne Antwort zur Auffrischung wieder */
export const REVIEW_AFTER_MS = 7 * 24 * 60 * 60_000;
/** Höchstens so viele Auffrischungen pro Runde, solange es neue oder vertraute Fragen gibt */
export const REVIEW_SLOTS = 2;
/** Fragen aus eigenen Arbeitsblättern machen höchstens diesen Anteil einer Runde aus (F10),
 * solange es andere Fragen gibt */
export const SHEET_SHARE = 0.3;

export const STAGE_NEW = 0;
export const STAGE_FAMILIAR = 1;
export const STAGE_MASTERED = 2;

/**
 * Mischt eine Kopie (Fisher-Yates), genau wie shuffle in Lernfluss.
 * @template T
 * @param {T[]} list
 * @param {() => number} [random]
 * @returns {T[]}
 */
export function shuffle(list, random = Math.random) {
  const copy = [...list];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

/**
 * Fragen einer Runde: zuerst höchstens ceil(60 %) vertraute (zuvor oft falsch beantwortete
 * zuerst, sonst zufällig), dann neue, den Rest wieder mit vertrauten auffüllen. Gemeisterte
 * kommen nicht vor. Wie pickRoundCards in Lernfluss: Gleicher Zufall ergibt dieselbe Runde.
 * @template Q
 * @param {Q[]} questions
 * @param {object} options
 * @param {(question: Q) => number} options.stageOf
 * @param {(question: Q) => number} options.missesOf
 * @param {number} [options.size]
 * @param {() => number} [options.random]
 * @returns {Q[]}
 */
export function pickRoundQuestions(questions, { stageOf, missesOf, size = ROUND_SIZE, random = Math.random }) {
  /** @param {number} stage */
  const ordered = (stage) => shuffle(questions.filter((question) => stageOf(question) === stage), random)
    .sort((a, b) => missesOf(b) - missesOf(a));
  const familiar = ordered(STAGE_FAMILIAR);
  const fresh = ordered(STAGE_NEW);
  const picked = familiar.splice(0, Math.ceil(size * FAMILIAR_SHARE));
  picked.push(...fresh.splice(0, size - picked.length));
  picked.push(...familiar.splice(0, size - picked.length));
  return shuffle(picked, random);
}

/**
 * Auffrischung: gemeisterte Fragen, die seit REVIEW_AFTER_MS nicht mehr beantwortet wurden, die
 * ältesten zuerst. Solange es neue oder vertraute Fragen gibt, höchstens REVIEW_SLOTS pro Runde
 * (der Rest der Runde folgt den Regeln von pickRoundQuestions); ist alles gemeistert, besteht die
 * Runde nur aus fälligen Auffrischungen, höchstens size.
 * @template Q
 * @param {Q[]} mastered gemeisterte Fragen
 * @param {object} options
 * @param {(question: Q) => string} options.lastAnsweredOf Zeitpunkt der letzten Antwort (ISO)
 * @param {boolean} options.othersLeft gibt es noch neue oder vertraute Fragen?
 * @param {Date} options.now
 * @param {number} [options.size]
 * @returns {Q[]}
 */
export function pickReviewQuestions(mastered, { lastAnsweredOf, othersLeft, now, size = ROUND_SIZE }) {
  const dueBefore = new Date(now.getTime() - REVIEW_AFTER_MS).toISOString();
  return mastered
    .filter((question) => lastAnsweredOf(question) <= dueBefore)
    .sort((a, b) => lastAnsweredOf(a).localeCompare(lastAnsweredOf(b)))
    .slice(0, othersLeft ? REVIEW_SLOTS : size);
}

/**
 * Kommt eine falsch beantwortete Frage am Rundenende noch einmal? Nur einmal pro Runde und nur,
 * wenn danach noch mindestens RETRY_GAP andere Fragen folgen (nie gleich danach). Sonst kommt sie
 * in einer späteren Runde wieder, sobald die Auswahl sie trifft (oft falsch beantwortete zuerst).
 * @param {{ isRetry: boolean, remainingAfter: number }} item remainingAfter: Einträge nach diesem
 */
export function repeatsLater({ isRetry, remainingAfter }) {
  return !isRetry && remainingAfter >= RETRY_GAP;
}

/**
 * War die Lösung eben noch zu sehen? Ja, wenn die letzte Antwort auf diese Frage falsch war, in
 * der laufenden Sitzung kam und seither weniger als RETRY_GAP andere Antworten kamen. Dann zählt
 * eine richtige Antwort noch nicht für den Aufstieg.
 * @param {{ lastWasWrong: boolean, answersSince: number, inSession?: boolean }} history
 */
export function solutionJustSeen({ lastWasWrong, answersSince, inSession = true }) {
  return lastWasWrong && inSession && answersSince < RETRY_GAP;
}

/**
 * @typedef {object} QuestionStage
 * @property {number} stage 0 neu, 1 vertraut, 2 gemeistert
 * @property {string | null} familiarRound Runde, in der die Frage (zuletzt) vertraut wurde
 */

/**
 * Neue Stufe einer Frage nach einer Antwort.
 * - Falsch: eine Stufe zurück. Wer von «gemeistert» zurückfällt, ist ab dieser Runde wieder
 *   vertraut und braucht für «gemeistert» eine richtige Antwort in einer späteren Runde.
 * - Richtig: eine Stufe höher, ausser bei einer Wiederholung am Rundenende oder wenn die Lösung
 *   eben noch zu sehen war. Stufe 2 («gemeistert») verlangt eine spätere Runde: Die Runde, in der
 *   die Frage vertraut wurde, muss ganz beendet sein (nicht abgebrochen), und die jetzige ist eine
 *   andere. War sie abgebrochen, beginnt die Zählung mit der jetzigen Runde neu.
 * @param {QuestionStage} state
 * @param {{ correct: boolean, isRetry: boolean, justSeen: boolean, round: string, familiarRoundDone: boolean }} answer
 *   familiarRoundDone: Die Runde aus state.familiarRound ist beendet (nicht nur abgebrochen)
 * @returns {QuestionStage}
 */
export function nextStage(state, { correct, isRetry, justSeen, round, familiarRoundDone }) {
  if (!correct) {
    const stage = Math.max(STAGE_NEW, state.stage - 1);
    return { stage, familiarRound: stage === STAGE_FAMILIAR ? round : null };
  }
  if (isRetry || justSeen) return state;
  if (state.stage === STAGE_NEW) return { stage: STAGE_FAMILIAR, familiarRound: round };
  if (state.stage === STAGE_FAMILIAR && state.familiarRound !== round) {
    return familiarRoundDone
      ? { stage: STAGE_MASTERED, familiarRound: state.familiarRound }
      : { stage: STAGE_FAMILIAR, familiarRound: round };
  }
  return state;
}
