// Übungsfragen: Prüfung mit zod und Speichern. Dieselbe Form gilt für Entwicklungsfragen, später
// für Fragen der KI (Schritt 8) und aus Arbeitsblättern (Schritt 10): Frage, genau vier
// verschiedene Optionen, eine richtige, Erklärung, optional ein Tipp, Bezug auf ein Handlungsziel.
import { z } from 'zod';

/** @typedef {import('node:sqlite').DatabaseSync} DatabaseSync */

// Steuer- und unsichtbare Zeichen (ausser Zeilenumbruch und Tab) haben in Fragen nichts zu suchen:
// Sie könnten Terminals (npm run reports) oder die Anzeige verändern
// eslint-disable-next-line no-control-regex -- genau diese Zeichen werden entfernt
const CONTROL_CHARS = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u00ad\u061c\u180e\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff]/g;
/** @param {z.ZodString} schema */
const clean = (schema) => schema.transform((text) => text.replace(/\r\n?/g, '\n').replace(CONTROL_CHARS, '').trim()).pipe(z.string().min(1));

export const QuestionSchema = z.object({
  objective: z.number().int().min(1),
  prompt: clean(z.string().trim().min(1).max(1000)),
  options: z.array(clean(z.string().trim().min(1).max(300))).length(4)
    .refine((options) => new Set(options.map((option) => option.toLowerCase())).size === 4, 'Optionen müssen verschieden sein'),
  correct: z.number().int().min(0).max(3),
  explanation: clean(z.string().trim().min(1).max(2000)),
  hint: clean(z.string().trim().min(1).max(500)).nullable().default(null),
});

/** @typedef {z.infer<typeof QuestionSchema>} Question */

export const QuestionSetSchema = z.object({
  module: z.string().regex(/^[1-9]\d{2}$/),
  version: z.number().int().min(1),
  language: z.enum(['de', 'en']),
  questions: z.array(QuestionSchema.extend({ key: z.string().regex(/^[a-z0-9-]{1,40}$/) })).min(1)
    .refine((questions) => new Set(questions.map((question) => question.key)).size === questions.length, 'Schlüssel doppelt'),
});

/**
 * Speichert Fragen zu einer Modulfassung. Gleicher Schlüssel: Korrekturen an Frage, Erklärung und
 * Tipp ändern die Frage an Ort (ID, Antworten und Stände bleiben). Ändern sich Optionen oder die
 * richtige Option, ist es eine neue Frage: Die alte wird zurückgezogen (offene Runden bewerten
 * weiter gegen das, was gezeigt wurde), die neue bekommt eine neue ID. Ausnahme Übersetzung: Andere
 * Sprache bei gleicher richtiger Option ist dieselbe Frage, der Stand bleibt. Handlungsziele müssen in
 * der gespeicherten Beschreibung vorkommen. Fehlt eine Frage dieser Quelle, wird sie zurückgezogen.
 * @param {DatabaseSync} db
 * @param {object} set
 * @param {'dev' | 'ai' | 'sheet'} set.source
 * @param {boolean} set.reviewed
 * @param {string} set.keyPrefix Schlüsselraum dieser Quelle, z. B. «dev:123-2»
 * @param {z.infer<typeof QuestionSetSchema>} set.data
 * @param {{ userId: string, sheetId: string }} [set.owner] private Fragen aus einem Arbeitsblatt
 * @param {Date} [now]
 * @returns {{ saved: number, retired: number }}
 */
export function saveQuestions(db, { source, reviewed, keyPrefix, data, owner }, now = new Date()) {
  const parsed = QuestionSetSchema.parse(data);
  const objectives = new Set(db.prepare(`
    SELECT o.number FROM objective o JOIN module_version m ON m.id = o.module_version_id
    WHERE m.number = ? AND m.version = ? AND m.language = 'de'
  `).all(parsed.module, parsed.version).map((row) => Number(row.number)));
  if (objectives.size === 0) throw new Error(`M${parsed.module} Version ${parsed.version} ist nicht importiert.`);
  const unknown = parsed.questions.filter((question) => !objectives.has(question.objective));
  if (unknown.length > 0) {
    throw new Error(`Handlungsziel fehlt in M${parsed.module}: ${unknown.map((q) => `${q.key} → ${q.objective}`).join(', ')}`);
  }

  const stamp = now.toISOString();
  const existing = db.prepare('SELECT id, options, correct_option, language FROM question WHERE source_key = ?');
  // Schlüssel der alten Fassung frei machen: «<schlüssel>#<id>» bleibt eindeutig
  const retireChanged = db.prepare("UPDATE question SET source_key = source_key || '#' || id, retired_at = ? WHERE id = ?");
  const upsert = db.prepare(`
    INSERT INTO question (source_key, source, reviewed, module_number, module_version, objective_number, language,
      prompt, options, correct_option, explanation, hint, created_at, updated_at, retired_at, owner_user_id, sheet_id)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?)
    ON CONFLICT (source_key) DO UPDATE SET
      reviewed = excluded.reviewed, objective_number = excluded.objective_number, language = excluded.language,
      prompt = excluded.prompt, options = excluded.options, correct_option = excluded.correct_option,
      explanation = excluded.explanation, hint = excluded.hint, updated_at = excluded.updated_at, retired_at = NULL
  `);
  db.exec('BEGIN');
  try {
    for (const question of parsed.questions) {
      const old = existing.get(`${keyPrefix}:${question.key}`);
      const translated = old !== undefined && old.language !== parsed.language;
      if (old && (Number(old.correct_option) !== question.correct || (!translated && old.options !== JSON.stringify(question.options)))) {
        retireChanged.run(stamp, Number(old.id));
      }
      upsert.run(`${keyPrefix}:${question.key}`, source, reviewed ? 1 : 0, parsed.module, parsed.version, question.objective,
        parsed.language, question.prompt, JSON.stringify(question.options), question.correct, question.explanation,
        question.hint, stamp, stamp, owner?.userId ?? null, owner?.sheetId ?? null);
    }
    const keys = parsed.questions.map((question) => `${keyPrefix}:${question.key}`);
    const { changes } = db.prepare(`
      UPDATE question SET retired_at = ?
      WHERE source_key LIKE ? ESCAPE '\\' AND retired_at IS NULL AND source_key NOT IN (SELECT value FROM json_each(?))
    `).run(stamp, `${keyPrefix.replace(/[\\%_]/g, (char) => `\\${char}`)}:%`, JSON.stringify(keys));
    db.exec('COMMIT');
    return { saved: parsed.questions.length, retired: Number(changes) };
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

/**
 * @typedef {object} StoredQuestion
 * @property {number} id
 * @property {number} objective
 * @property {'de' | 'en'} language
 * @property {string} prompt
 * @property {string[]} options
 * @property {number} correct
 * @property {string} explanation
 * @property {string | null} hint
 * @property {'dev' | 'ai' | 'sheet'} source
 * @property {boolean} reviewed
 * @property {boolean} retired zurückgezogen: kommt in keine neue Runde und nicht mehr als Wiederholung
 * @property {string | null} sheetId aus diesem Arbeitsblatt (private Frage)
 */

/**
 * @param {Record<string, unknown>} row
 * @returns {StoredQuestion}
 */
export function toQuestion(row) {
  return {
    id: Number(row.id),
    objective: Number(row.objective_number),
    language: /** @type {StoredQuestion['language']} */ (row.language),
    prompt: String(row.prompt),
    options: JSON.parse(String(row.options)),
    correct: Number(row.correct_option),
    explanation: String(row.explanation),
    hint: row.hint === null ? null : String(row.hint),
    source: /** @type {StoredQuestion['source']} */ (row.source),
    reviewed: row.reviewed === 1,
    retired: row.retired_at !== null && row.retired_at !== undefined,
    sheetId: row.sheet_id === null || row.sheet_id === undefined ? null : String(row.sheet_id),
  };
}

/**
 * Aktive Fragen einer Modulfassung (die geteilten sind englisch; ältere aus Arbeitsblättern können
 * deutsch sein), optional nur eines Handlungsziels: die geteilten und die privaten dieser Person (aus ihren
 * Arbeitsblättern). Ohne userId nur die geteilten.
 * @param {DatabaseSync} db
 * @param {{ number: string, version: number, objective?: number | null, userId?: string | null }} module
 * @returns {StoredQuestion[]}
 */
export function activeQuestions(db, { number, version, objective = null, userId = null }) {
  return db.prepare(`
    SELECT * FROM question
    WHERE module_number = ? AND module_version = ? AND retired_at IS NULL
      AND (? IS NULL OR objective_number = ?) AND (owner_user_id IS NULL OR owner_user_id = ?)
    ORDER BY id
  `).all(number, version, objective, objective, userId).map(toQuestion);
}

/**
 * Anzahl aktiver Fragen pro Handlungsziel. Das Dashboard bietet «Start practice» und «Practise»
 * nur an, wo es Fragen gibt.
 * @param {DatabaseSync} db
 * @param {{ number: string, version: number, userId?: string | null }} module
 * @returns {{ total: number, byObjective: Record<string, number> }}
 */
export function questionCounts(db, { number, version, userId = null }) {
  const rows = db.prepare(`
    SELECT objective_number, count(*) AS n FROM question
    WHERE module_number = ? AND module_version = ? AND retired_at IS NULL
      AND (owner_user_id IS NULL OR owner_user_id = ?)
    GROUP BY objective_number
  `).all(number, version, userId);
  return {
    total: rows.reduce((sum, row) => sum + Number(row.n), 0),
    byObjective: Object.fromEntries(rows.map((row) => [String(row.objective_number), Number(row.n)])),
  };
}
