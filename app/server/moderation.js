// Moderation ohne Admin-Login (Plan Schritt 12): Meldungen («Report a problem») ansehen und
// Fragen sperren, per Befehl im Terminal (tools/reports.js, tools/question-disable.js).
// Eine gesperrte Frage ist zurückgezogen: Sie kommt in keine neue Runde mehr; Antworten und
// Fortschritt bleiben. Offene Meldungen zu ihr gelten damit als erledigt.

/** @typedef {import('node:sqlite').DatabaseSync} DatabaseSync */

/**
 * Offene Meldungen, nach Frage zusammengefasst (meiste zuerst).
 * @param {DatabaseSync} db
 * @returns {Array<{ questionId: number, reports: number, reasons: Record<string, number>, source: string, module: string,
 *   version: number, objective: number, prompt: string, retired: boolean, firstAt: string, lastAt: string }>}
 */
export function openReports(db) {
  return db.prepare(`
    SELECT q.id, q.source, q.module_number, q.module_version, q.objective_number, q.prompt, q.retired_at,
      count(*) AS n, min(r.created_at) AS first_at, max(r.created_at) AS last_at,
      sum(r.reason = 'wrong_answer') AS wrong, sum(r.reason = 'unclear') AS unclear, sum(r.reason = 'other') AS other
    FROM report r JOIN question q ON q.id = r.question_id
    WHERE r.resolved_at IS NULL AND q.owner_user_id IS NULL
    GROUP BY q.id ORDER BY n DESC, last_at DESC
  `).all().map((row) => ({
    questionId: Number(row.id),
    reports: Number(row.n),
    reasons: { wrong_answer: Number(row.wrong), unclear: Number(row.unclear), other: Number(row.other) },
    source: String(row.source),
    module: String(row.module_number),
    version: Number(row.module_version),
    objective: Number(row.objective_number),
    prompt: String(row.prompt),
    retired: row.retired_at !== null,
    firstAt: String(row.first_at),
    lastAt: String(row.last_at),
  }));
}

/**
 * Sperrt eine Frage und erledigt ihre offenen Meldungen.
 * @param {DatabaseSync} db
 * @param {number} questionId
 * @param {Date} [now]
 * @returns {{ found: boolean, alreadyRetired: boolean, resolved: number }}
 */
export function disableQuestion(db, questionId, now = new Date()) {
  const row = db.prepare('SELECT retired_at FROM question WHERE id = ?').get(questionId);
  if (!row) return { found: false, alreadyRetired: false, resolved: 0 };
  const stamp = now.toISOString();
  db.prepare('UPDATE question SET retired_at = coalesce(retired_at, ?), updated_at = ? WHERE id = ?').run(stamp, stamp, questionId);
  const { changes } = db.prepare('UPDATE report SET resolved_at = ? WHERE question_id = ? AND resolved_at IS NULL').run(stamp, questionId);
  return { found: true, alreadyRetired: row.retired_at !== null, resolved: Number(changes) };
}
