// Datenschutz (Schritt 12): Auskunft als JSON-Export und «Delete my account».
// - Export: alles, was StudyMate über eine Person speichert (Konto oder Gast), lesbar als JSON.
//   Fragen erscheinen mit ihrem Text, damit die Antworten verständlich sind; Inhalte geteilter
//   Fragen sind keine Personendaten, gehören aber zur Antwort.
// - Löschen: die Zeile in «user» löschen; Sessions, Konten, Module, Runden, Antworten, Stände,
//   Blätter, private Fragen, Meldungen und Jobs folgen über ON DELETE CASCADE (ein Test prüft,
//   dass jeder Fremdschlüssel auf «user» mitlöscht). Die Dateien der Blätter verschwinden gleich mit.
import fs from 'node:fs';
import path from 'node:path';
import { scrubDeleted } from './db.js';

/** @typedef {import('node:sqlite').DatabaseSync} DatabaseSync */

const USER_ID = /^[A-Za-z0-9_-]{1,64}$/;

/**
 * Alle gespeicherten Daten einer Person.
 * @param {DatabaseSync} db
 * @param {string} userId
 * @param {Date} [now]
 */
export function exportUserData(db, userId, now = new Date()) {
  const user = db.prepare('SELECT name, email, emailVerified, createdAt, updatedAt, isAnonymous FROM "user" WHERE id = ?').get(userId);
  if (!user) return null;
  const all = (/** @type {string} */ sql) => db.prepare(sql).all(userId).map((row) => ({ ...row }));
  /** @param {unknown} value */
  const json = (value) => (typeof value === 'string' && value !== '' ? JSON.parse(value) : null);
  return {
    exportedAt: now.toISOString(),
    about: 'Everything StudyMate stores about you. Shared practice questions appear with your answers so that they make sense.',
    account: {
      email: user.isAnonymous ? null : String(user.email),
      name: user.name ? String(user.name) : null,
      emailVerified: Boolean(user.emailVerified),
      guest: Boolean(user.isAnonymous),
      createdAt: String(user.createdAt),
      updatedAt: String(user.updatedAt),
    },
    sessions: all('SELECT createdAt, updatedAt, expiresAt, ipAddress, userAgent FROM session WHERE userId = ?'),
    modules: all('SELECT module_number AS module, exam_date AS examDate, last_opened_at AS lastOpenedAt FROM user_module WHERE user_id = ? ORDER BY module_number'),
    rounds: all(`SELECT id, module_number AS module, module_version AS version, objective_number AS objective,
      created_at AS createdAt, finished_at AS finishedAt, abandoned_at AS abandonedAt FROM practice_round WHERE user_id = ? ORDER BY created_at`),
    roundItems: all(`
      SELECT ri.round_id AS round, ri.position, ri.is_retry AS isRetry, ri.is_review AS isReview, q.prompt AS question
      FROM round_item ri JOIN practice_round r ON r.id = ri.round_id JOIN question q ON q.id = ri.question_id
      WHERE r.user_id = ? ORDER BY r.created_at, ri.position`)
      .map((row) => ({ ...row, isRetry: row.isRetry === 1, isReview: row.isReview === 1 })),
    answers: all(`
      SELECT a.answered_at AS answeredAt, a.round_id AS round, a.position, q.module_number AS module, q.objective_number AS objective,
        q.prompt AS question, q.options, a.chosen_option AS chosenOption, a.correct, a.stage_before AS stageBefore,
        a.stage_after AS stageAfter, a.repeat_added AS repeatAdded
      FROM answer a JOIN question q ON q.id = a.question_id WHERE a.user_id = ? ORDER BY a.answered_at, a.id`)
      .map((row) => {
        const options = json(row.options) ?? [];
        return {
          ...row,
          options: undefined,
          chosenAnswer: row.chosenOption === null ? null : options[Number(row.chosenOption)] ?? null,
          dontKnow: row.chosenOption === null,
          correct: row.correct === 1,
          repeatAdded: row.repeatAdded === 1,
        };
      }),
    questionStates: all(`
      SELECT q.module_number AS module, q.objective_number AS objective, q.prompt AS question, s.stage, s.misses, s.updated_at AS updatedAt
      FROM question_state s JOIN question q ON q.id = s.question_id WHERE s.user_id = ? ORDER BY s.updated_at`),
    sheets: all(`
      SELECT s.id, s.module_number AS module, s.module_version AS version, s.file_name AS name, s.kind, s.size, s.status,
        s.error, s.matched_objectives AS matchedObjectives, s.page_count AS pageCount, s.question_count AS questionCount,
        s.created_at AS createdAt, s.original_deleted AS originalDeleted, t.text
      FROM sheet s LEFT JOIN sheet_text t ON t.sheet_id = s.id WHERE s.user_id = ? ORDER BY s.created_at`)
      .map((row) => ({ ...row, matchedObjectives: json(row.matchedObjectives), originalDeleted: row.originalDeleted === 1 })),
    sheetQuestions: all(`
      SELECT module_number AS module, objective_number AS objective, prompt, options, correct_option AS correctOption,
        explanation, hint, created_at AS createdAt, retired_at AS retiredAt
      FROM question WHERE owner_user_id = ? ORDER BY id`)
      .map((row) => ({ ...row, options: json(row.options) })),
    reports: all(`
      SELECT r.reason, r.created_at AS createdAt, r.resolved_at AS resolvedAt, q.module_number AS module, q.prompt AS question
      FROM report r JOIN question q ON q.id = r.question_id WHERE r.user_id = ? ORDER BY r.created_at`),
    jobs: all(`SELECT kind, status, error, created_at AS createdAt, updated_at AS updatedAt FROM job WHERE requested_by = ? ORDER BY id`),
  };
}

/**
 * Löscht eine Person mit allem, was an ihr hängt, und die Dateien ihrer Blätter.
 * @param {DatabaseSync} db
 * @param {string} uploadsDir
 * @param {string} userId
 * @returns {boolean} false, wenn es die Person nicht gab
 */
export function deleteUser(db, uploadsDir, userId) {
  const { changes } = db.prepare('DELETE FROM "user" WHERE id = ?').run(userId);
  if (USER_ID.test(userId)) fs.rmSync(path.join(uploadsDir, userId), { recursive: true, force: true });
  scrubDeleted(db);
  return Number(changes) > 0;
}
