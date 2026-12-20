// Übungsrunden auf dem Server: Runde zusammenstellen (Lern-Engine), Frage ohne Lösung
// ausliefern, Antwort bewerten, Stand und Protokoll speichern. Die Reihenfolge der Optionen wird
// pro Eintrag gemischt und gespeichert; der Browser schickt nur, welche angezeigte Option er
// gewählt hat. Jede Antwort trägt eine Kennung des Browsers (client_id): Kommt sie zweimal an
// (Netzfehler, Doppelklick), zählt sie einmal, und die Rückmeldung ist dieselbe.
// Die Datenbank-Schritte einer Antwort laufen synchron in einer Transaktion: Zwei Tabs können
// dieselbe Frage nicht beide beantworten.
import { randomBytes } from 'node:crypto';
import {
  ROUND_SIZE, SESSION_WINDOW_MS, SHEET_SHARE, STAGE_MASTERED, STAGE_NEW, nextStage, pickReviewQuestions, pickRoundQuestions,
  repeatsLater, shuffle, solutionJustSeen,
} from '../../shared/practice-engine.js';
import { activeQuestions, toQuestion } from './questions.js';

/** @typedef {import('node:sqlite').DatabaseSync} DatabaseSync */
/** @typedef {Record<string, any>} Row */

const ROUND_ID = /^[A-Za-z0-9_-]{22}$/;
const OPTION_INDEXES = [0, 1, 2, 3];

/**
 * @typedef {object} ObjectiveRef
 * @property {number} number
 * @property {string | null} text Wortlaut des Handlungsziels (englisch, wo es eine Übersetzung gibt)
 * @property {'de' | 'en'} language Sprache von text
 */

/**
 * @typedef {object} OpenQuestion Frage ohne Lösung
 * @property {number} position
 * @property {boolean} isRetry Wiederholung am Rundenende
 * @property {boolean} isReview gemeisterte Frage, die zur Auffrischung wiederkommt
 * @property {'de' | 'en'} language Sprache von Frage, Optionen, Tipp und Erklärung
 * @property {string} prompt
 * @property {string[]} options in angezeigter Reihenfolge
 * @property {string | null} hint
 * @property {ObjectiveRef} objective
 * @property {'dev' | 'ai' | 'sheet'} origin
 * @property {string | null} sheetName Dateiname des Arbeitsblatts («from your sheet · …»)
 * @property {boolean} reviewed
 */

/**
 * @typedef {OpenQuestion & {
 *   chosen: number | null, dontKnow: boolean, correctChoice: number, correct: boolean, explanation: string,
 *   stageBefore: number, stageAfter: number, repeatsLater: boolean,
 * }} AnswerResult Auswertung einer beantworteten Frage (Indizes in angezeigter Reihenfolge;
 *   chosen null bei «I don't know»)
 */

/**
 * @typedef {object} RoundView
 * @property {string} id
 * @property {string} module
 * @property {number | null} objective nur dieses Handlungsziel, sonst null
 * @property {number} total Einträge einschliesslich Wiederholungen
 * @property {number} answered
 * @property {number} correct
 * @property {boolean} finished
 * @property {boolean} abandoned abgebrochen, weil eine andere Auswahl gestartet wurde
 * @property {OpenQuestion | null} current nächste offene Frage
 * @property {AnswerResult | null} last Auswertung der letzten Antwort (z. B. nach dem Neuladen)
 * @property {RoundSummary | null} summary am Rundenende
 */

/**
 * @typedef {object} RoundSummary
 * @property {number} answered
 * @property {number} correct
 * @property {number} promoted Antworten, nach denen eine Frage eine Stufe höher steht
 * @property {number} demoted
 * @property {Array<ObjectiveRef & { answered: number, correct: number }>} objectives
 */

/**
 * @param {DatabaseSync} db
 * @param {string} number
 * @param {number} version
 * @returns {Map<number, { text: string, language: 'de' | 'en' }>}
 */
function objectiveTexts(db, number, version) {
  return new Map(db.prepare(`
    SELECT o.number, coalesce(o.text_en, o.text) AS text, o.text_en IS NOT NULL AS translated FROM objective o JOIN module_version m ON m.id = o.module_version_id
    WHERE m.number = ? AND m.version = ? AND m.language = 'de'
  `).all(number, version).map((row) => [Number(row.number), { text: String(row.text), language: row.translated ? 'en' : 'de' }]));
}

/**
 * Runde einer Person (fremde und unbekannte Runden sehen gleich aus: null).
 * @param {DatabaseSync} db
 * @param {string} userId
 * @param {string} roundId
 * @returns {Row | null}
 */
export function loadRound(db, userId, roundId) {
  if (!ROUND_ID.test(roundId)) return null;
  return db.prepare('SELECT * FROM practice_round WHERE id = ? AND user_id = ?').get(roundId, userId) ?? null;
}

/**
 * @param {Row} item Zeile aus round_item mit den Spalten der Frage
 * @param {ReturnType<typeof objectiveTexts>} texts
 * @returns {OpenQuestion}
 */
function openQuestion(item, texts) {
  const question = toQuestion({ ...item, id: item.question_id });
  const order = /** @type {number[]} */ (JSON.parse(item.option_order));
  return {
    position: Number(item.position),
    isRetry: item.is_retry === 1,
    isReview: item.is_review === 1,
    language: question.language,
    prompt: question.prompt,
    options: order.map((index) => question.options[index]),
    hint: question.hint,
    objective: { number: question.objective, ...(texts.get(question.objective) ?? { text: null, language: 'en' }) },
    origin: question.source,
    sheetName: item.sheet_name === null || item.sheet_name === undefined ? null : String(item.sheet_name),
    reviewed: question.reviewed,
  };
}

/**
 * Aktueller Stand einer Runde für den Browser. Die Lösung einer offenen Frage steht nie darin.
 * @param {DatabaseSync} db
 * @param {Row} round
 * @returns {RoundView}
 */
export function roundView(db, round) {
  const items = db.prepare(`
    SELECT ri.position, ri.is_retry, ri.is_review, ri.option_order, ri.question_id, q.*, s.file_name AS sheet_name
    FROM round_item ri JOIN question q ON q.id = ri.question_id LEFT JOIN sheet s ON s.id = q.sheet_id
    WHERE ri.round_id = ? ORDER BY ri.position
  `).all(round.id);
  const answers = new Map(db.prepare('SELECT * FROM answer WHERE round_id = ? ORDER BY position').all(round.id)
    .map((row) => [Number(row.position), row]));
  const texts = objectiveTexts(db, round.module_number, Number(round.module_version));
  const results = items.filter((item) => answers.has(Number(item.position)))
    .map((item) => answerResult(item, /** @type {Row} */ (answers.get(Number(item.position))), texts));
  const open = items.find((item) => !answers.has(Number(item.position)));
  const finished = Boolean(round.finished_at);
  return {
    id: String(round.id),
    module: String(round.module_number),
    objective: round.objective_number === null ? null : Number(round.objective_number),
    total: items.length,
    answered: results.length,
    correct: results.filter((result) => result.correct).length,
    finished,
    abandoned: Boolean(round.abandoned_at),
    current: open ? openQuestion(open, texts) : null,
    last: results.at(-1) ?? null,
    summary: finished ? summarize(results) : null,
  };
}

/**
 * @param {Row} item Zeile aus round_item mit den Spalten der Frage
 * @param {Row} answer Zeile aus answer
 * @param {ReturnType<typeof objectiveTexts>} texts
 * @returns {AnswerResult}
 */
function answerResult(item, answer, texts) {
  const open = openQuestion(item, texts);
  const order = /** @type {number[]} */ (JSON.parse(item.option_order));
  const dontKnow = answer.chosen_option === null;
  return {
    ...open,
    chosen: dontKnow ? null : order.indexOf(Number(answer.chosen_option)),
    dontKnow,
    correctChoice: order.indexOf(Number(item.correct_option)),
    correct: answer.correct === 1,
    explanation: String(item.explanation),
    stageBefore: Number(answer.stage_before),
    stageAfter: Number(answer.stage_after),
    repeatsLater: answer.repeat_added === 1,
  };
}

/**
 * @param {AnswerResult[]} results
 * @returns {RoundSummary}
 */
function summarize(results) {
  /** @type {Map<number, ObjectiveRef & { answered: number, correct: number }>} */
  const objectives = new Map();
  for (const result of results) {
    const entry = objectives.get(result.objective.number) ?? { ...result.objective, answered: 0, correct: 0 };
    entry.answered++;
    if (result.correct) entry.correct++;
    objectives.set(result.objective.number, entry);
  }
  return {
    answered: results.length,
    correct: results.filter((result) => result.correct).length,
    promoted: results.filter((result) => result.stageAfter > result.stageBefore).length,
    demoted: results.filter((result) => result.stageAfter < result.stageBefore).length,
    objectives: [...objectives.values()].sort((a, b) => a.number - b.number),
  };
}

/**
 * Neueste offene Runde einer Person in einem Modul (zum Weitermachen nach dem Neuladen).
 * @param {DatabaseSync} db
 * @param {string} userId
 * @param {{ number: string, version: number }} module
 * @returns {RoundView | null}
 */
export function findOpenRound(db, userId, { number, version }) {
  const round = db.prepare(`
    SELECT * FROM practice_round
    WHERE user_id = ? AND module_number = ? AND module_version = ? AND finished_at IS NULL AND abandoned_at IS NULL
    ORDER BY created_at DESC, rowid DESC LIMIT 1
  `).get(userId, number, version);
  return round ? roundView(db, round) : null;
}

/**
 * Bricht eine offene Runde ab: ohne Antworten wird sie gelöscht (sie enthält nichts), sonst als
 * abgebrochen markiert (die Antworten bleiben im Protokoll).
 * @param {DatabaseSync} db
 * @param {Row} round
 * @param {Date} now
 */
function abandonRound(db, round, now) {
  const answered = Number(db.prepare('SELECT count(*) AS n FROM answer WHERE round_id = ?').get(round.id)?.n);
  if (answered === 0) db.prepare('DELETE FROM practice_round WHERE id = ?').run(round.id);
  else db.prepare('UPDATE practice_round SET abandoned_at = ? WHERE id = ?').run(now.toISOString(), round.id);
}

/**
 * Runde starten oder weitermachen. Pro Person und Modul gibt es höchstens eine offene Runde:
 * Gleiche Auswahl (Fassung und Handlungsziel) → die offene Runde geht weiter (zwei Tabs, Neuladen).
 * Andere Auswahl → die offene wird abgebrochen und eine neue beginnt. Ohne Fragen oder wenn alle
 * gemeistert sind, gibt es keine Runde (mit Grund); eine offene Runde bleibt dann, wie sie ist.
 * @param {DatabaseSync} db
 * @param {object} options
 * @param {string} options.userId
 * @param {string} options.number Modulnummer
 * @param {number} options.version Modulversion
 * @param {number | null} [options.objective] nur dieses Handlungsziel
 * @param {() => number} [options.random]
 * @param {Date} [options.now]
 * @returns {{ round: RoundView, resumed: boolean } | { round: null, reason: 'no_questions' | 'all_mastered' }}
 */
export function startRound(db, { userId, number, version, objective = null, random = Math.random, now = new Date() }) {
  const open = db.prepare(`
    SELECT * FROM practice_round
    WHERE user_id = ? AND module_number = ? AND finished_at IS NULL AND abandoned_at IS NULL
    ORDER BY created_at DESC, rowid DESC
  `).all(userId, number);
  const same = open.find((round) => Number(round.module_version) === version && (round.objective_number ?? null) === objective);
  if (same) {
    for (const round of open) if (round !== same) abandonRound(db, round, now);
    return { round: roundView(db, same), resumed: true };
  }

  const questions = activeQuestions(db, { number, version, objective, userId });
  if (questions.length === 0) return { round: null, reason: 'no_questions' };
  const ids = JSON.stringify(questions.map((question) => question.id));
  const states = new Map(db.prepare(`
    SELECT question_id, stage, updated_at FROM question_state WHERE user_id = ? AND question_id IN (SELECT value FROM json_each(?))
  `).all(userId, ids).map((row) => [Number(row.question_id), { stage: Number(row.stage), lastAnswered: String(row.updated_at) }]));
  const stageOf = (/** @type {{ id: number }} */ question) => states.get(question.id)?.stage ?? STAGE_NEW;
  // Wie in Lernfluss zählen nur Fehler der laufenden Sitzung für die Reihenfolge
  const recentMisses = new Map(db.prepare(`
    SELECT question_id, count(*) AS n FROM answer
    WHERE user_id = ? AND correct = 0 AND answered_at > ? AND question_id IN (SELECT value FROM json_each(?))
    GROUP BY question_id
  `).all(userId, new Date(now.getTime() - SESSION_WINDOW_MS).toISOString(), ids).map((row) => [Number(row.question_id), Number(row.n)]));
  // Fällige Auffrischungen zuerst (höchstens 2, solange es Neues gibt), der Rest wie in Lernfluss
  const review = pickReviewQuestions(questions.filter((question) => stageOf(question) === STAGE_MASTERED), {
    lastAnsweredOf: (question) => states.get(question.id)?.lastAnswered ?? '',
    othersLeft: questions.some((question) => stageOf(question) !== STAGE_MASTERED),
    now,
  });
  const size = ROUND_SIZE - review.length;
  /** @param {typeof questions} pool @param {number} n */
  const pick = (pool, n) => pickRoundQuestions(pool, { stageOf, missesOf: (question) => recentMisses.get(question.id) ?? 0, size: n, random });
  const sheetPool = questions.filter((question) => question.sheetId !== null);
  let learning;
  if (sheetPool.length === 0) {
    learning = pick(questions, size);
  } else {
    // Blatt-Fragen höchstens SHEET_SHARE der ganzen Runde (Auffrischungen aus Blättern zählen mit);
    // fehlen andere, füllen weitere Blatt-Fragen auf
    const sheetReviews = review.filter((question) => question.sheetId !== null).length;
    const sheetPick = pick(sheetPool, Math.max(0, Math.min(size, Math.ceil(ROUND_SIZE * SHEET_SHARE) - sheetReviews)));
    const modulePick = pick(questions.filter((question) => question.sheetId === null), size - sheetPick.length);
    const extra = pick(sheetPool.filter((question) => !sheetPick.includes(question)), size - sheetPick.length - modulePick.length);
    learning = shuffle([...sheetPick, ...modulePick, ...extra], random);
  }
  const reviewIds = new Set(review.map((question) => question.id));
  const picked = review.length > 0 ? shuffle([...learning, ...review], random) : learning;
  if (picked.length === 0) return { round: null, reason: 'all_mastered' };

  const id = randomBytes(16).toString('base64url');
  db.exec('BEGIN');
  try {
    for (const round of open) abandonRound(db, round, now);
    db.prepare(`
      INSERT INTO practice_round (id, user_id, module_number, module_version, objective_number, created_at)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run(id, userId, number, version, objective, now.toISOString());
    const insert = db.prepare('INSERT INTO round_item (round_id, position, question_id, is_retry, is_review, option_order) VALUES (?, ?, ?, 0, ?, ?)');
    picked.forEach((question, position) => insert.run(id, position, question.id, reviewIds.has(question.id) ? 1 : 0,
      JSON.stringify(shuffle(OPTION_INDEXES, random))));
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
  return { round: roundView(db, /** @type {Row} */ (loadRound(db, userId, id))), resumed: false };
}

/**
 * Bewertet eine Antwort und speichert sie mit dem neuen Stand der Frage.
 * @param {DatabaseSync} db
 * @param {object} options
 * @param {string} options.userId
 * @param {string} options.roundId
 * @param {number} options.position Eintrag, der beantwortet wird (muss der nächste offene sein)
 * @param {number | null} options.choice gewählte Option in angezeigter Reihenfolge (0–3); null: «I don't know»
 * @param {string} options.clientId Kennung des Browsers für genau diese Antwort
 * @param {() => number} [options.random]
 * @param {Date} [options.now]
 * @returns {{ status: number, body: Record<string, unknown> }}
 */
export function answerRound(db, { userId, roundId, position, choice, clientId, random = Math.random, now = new Date() }) {
  const round = loadRound(db, userId, roundId);
  if (!round) return { status: 404, body: { error: 'round_not_found' } };

  // Dieselbe Antwort noch einmal (Netzfehler, Doppelklick): gleiche Rückmeldung, nichts doppelt
  const earlier = db.prepare('SELECT round_id, position FROM answer WHERE user_id = ? AND client_id = ?').get(userId, clientId);
  if (earlier) {
    if (earlier.round_id !== roundId || Number(earlier.position) !== position) return { status: 409, body: { error: 'client_id_reused' } };
    const view = roundView(db, round);
    return { status: 200, body: { result: resultAt(db, round, position), round: view } };
  }
  if (round.abandoned_at) return { status: 409, body: { error: 'round_abandoned', round: roundView(db, round) } };
  const items = db.prepare('SELECT position, question_id, is_retry, option_order FROM round_item WHERE round_id = ? ORDER BY position')
    .all(roundId);
  // Den Eintrag gibt es nicht mehr: Seine Frage kam aus einem Arbeitsblatt, das inzwischen gelöscht wurde
  if (db.prepare('SELECT 1 FROM round_item_removed WHERE round_id = ? AND position = ?').get(roundId, position)) {
    return { status: 409, body: { error: 'item_removed', round: roundView(db, round) } };
  }
  if (round.finished_at) return { status: 409, body: { error: 'round_finished', round: roundView(db, round) } };

  const answered = new Set(db.prepare('SELECT position FROM answer WHERE round_id = ?').all(roundId).map((row) => Number(row.position)));
  const index = items.findIndex((item) => !answered.has(Number(item.position)));
  // Schon beantwortet (z. B. in einem anderen Tab) oder nicht an der Reihe
  if (index < 0 || Number(items[index].position) !== position) {
    return { status: 409, body: { error: 'not_current', round: roundView(db, round) } };
  }
  const item = items[index];
  const order = /** @type {number[]} */ (JSON.parse(String(item.option_order)));
  const question = toQuestion(/** @type {Row} */ (db.prepare('SELECT * FROM question WHERE id = ?').get(item.question_id)));
  // «I don't know» (keine Option): zählt wie eine falsche Antwort, die Erklärung kommt trotzdem
  const chosenOption = choice === null ? null : order[choice];
  const correct = chosenOption !== null && chosenOption === question.correct;

  const state = db.prepare('SELECT stage, familiar_round, misses FROM question_state WHERE user_id = ? AND question_id = ?')
    .get(userId, question.id);
  const before = { stage: Number(state?.stage ?? STAGE_NEW), familiarRound: /** @type {string | null} */ (state?.familiar_round ?? null) };
  const previous = db.prepare('SELECT id, correct, answered_at FROM answer WHERE user_id = ? AND question_id = ? ORDER BY id DESC LIMIT 1')
    .get(userId, question.id);
  const answersSince = previous
    ? Number(db.prepare('SELECT count(*) AS n FROM answer WHERE user_id = ? AND id > ?').get(userId, previous.id)?.n)
    : 0;
  const inSession = previous ? String(previous.answered_at) > new Date(now.getTime() - SESSION_WINDOW_MS).toISOString() : false;
  // «Gemeistert» erst nach einer ganz beendeten früheren Runde (abgebrochene zählen nicht)
  const familiarRoundDone = before.familiarRound !== null
    && Boolean(db.prepare('SELECT 1 AS done FROM practice_round WHERE id = ? AND finished_at IS NOT NULL').get(before.familiarRound));
  const isRetry = item.is_retry === 1;
  const after = nextStage(before, {
    correct,
    isRetry,
    justSeen: solutionJustSeen({ lastWasWrong: previous?.correct === 0, answersSince, inSession }),
    round: roundId,
    familiarRoundDone,
  });
  const remainingAfter = items.length - index - 1;
  // Zurückgezogene Fragen kommen nicht mehr als Wiederholung
  const repeat = !correct && !question.retired && repeatsLater({ isRetry, remainingAfter });
  const stamp = now.toISOString();

  db.exec('BEGIN');
  try {
    db.prepare(`
      INSERT INTO answer (user_id, client_id, round_id, position, question_id, chosen_option, correct, stage_before,
        stage_after, repeat_added, answered_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(userId, clientId, roundId, position, question.id, chosenOption, correct ? 1 : 0, before.stage, after.stage,
      repeat ? 1 : 0, stamp);
    db.prepare(`
      INSERT INTO question_state (user_id, question_id, stage, familiar_round, misses, updated_at) VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT (user_id, question_id) DO UPDATE SET
        stage = excluded.stage, familiar_round = excluded.familiar_round, misses = excluded.misses, updated_at = excluded.updated_at
    `).run(userId, question.id, after.stage, after.familiarRound, Number(state?.misses ?? 0) + (correct ? 0 : 1), stamp);
    if (repeat) {
      // Hinter allen bisherigen Positionen, auch hinter entfernten (gelöschtes Blatt)
      const last = Number(db.prepare(`
        SELECT max(position) AS p FROM (
          SELECT position FROM round_item WHERE round_id = ? UNION ALL SELECT position FROM round_item_removed WHERE round_id = ?)
      `).get(roundId, roundId)?.p);
      db.prepare('INSERT INTO round_item (round_id, position, question_id, is_retry, option_order) VALUES (?, ?, ?, 1, ?)')
        .run(roundId, last + 1, question.id, JSON.stringify(shuffle(OPTION_INDEXES, random)));
    } else if (remainingAfter === 0) {
      db.prepare('UPDATE practice_round SET finished_at = ? WHERE id = ?').run(stamp, roundId);
    }
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
  const updated = /** @type {Row} */ (loadRound(db, userId, roundId));
  return { status: 200, body: { result: resultAt(db, updated, position), round: roundView(db, updated) } };
}

/**
 * Auswertung eines schon beantworteten Eintrags.
 * @param {DatabaseSync} db
 * @param {Row} round
 * @param {number} position
 * @returns {AnswerResult}
 */
function resultAt(db, round, position) {
  const item = /** @type {Row} */ (db.prepare(`
    SELECT ri.position, ri.is_retry, ri.is_review, ri.option_order, ri.question_id, q.*, s.file_name AS sheet_name
    FROM round_item ri JOIN question q ON q.id = ri.question_id LEFT JOIN sheet s ON s.id = q.sheet_id
    WHERE ri.round_id = ? AND ri.position = ?
  `).get(round.id, position));
  const answer = /** @type {Row} */ (db.prepare('SELECT * FROM answer WHERE round_id = ? AND position = ?').get(round.id, position));
  return answerResult(item, answer, objectiveTexts(db, round.module_number, Number(round.module_version)));
}
