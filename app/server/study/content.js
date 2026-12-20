// Feste Lerninhalte eines Moduls neben den Multiple-Choice-Fragen: schriftliche Aufgaben mit
// Musterlösung und die wichtigsten Begriffe mit Abkürzungen. Sie werden einmal geschrieben und
// eingespielt (tools/import-content.js); beim Anzeigen läuft keine KI und es entstehen keine Kosten.
import { z } from 'zod';

/** @typedef {import('node:sqlite').DatabaseSync} DatabaseSync */

// Wie in practice/questions.js: Steuer- und unsichtbare Zeichen (ausser Zeilenumbruch und Tab) weg
// eslint-disable-next-line no-control-regex -- genau diese Zeichen werden entfernt
const CONTROL_CHARS = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u00ad\u061c\u180e\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff]/g;
/** @param {number} max */
const text = (max) => z.string().max(max)
  .transform((value) => value.replace(/\r\n?/g, '\n').replace(CONTROL_CHARS, '').trim()).pipe(z.string().min(1));
const key = z.string().regex(/^[a-z0-9-]{1,40}$/);
/**
 * @template T
 * @param {T[]} items
 * @param {(item: T) => string} pick
 */
const unique = (items, pick) => new Set(items.map(pick)).size === items.length;

export const ContentSchema = z.strictObject({
  module: z.string().regex(/^[1-9]\d{2}$/),
  version: z.number().int().min(1),
  language: z.literal('de'),
  written: z.array(z.strictObject({
    key,
    objective: z.number().int().min(1),
    prompt: text(1500),
    modelAnswer: text(3000),
    // Punkte, mit denen man die eigene Antwort selbst prüft
    keyPoints: z.array(text(300)).min(2).max(6),
  })).min(1).refine((items) => unique(items, (item) => item.key), 'Schlüssel doppelt'),
  terms: z.array(z.strictObject({
    key,
    term: text(120),
    abbreviation: text(30).nullable(),
    explanation: text(600),
  })).min(1).refine((items) => unique(items, (item) => item.key), 'Schlüssel doppelt')
    .refine((items) => unique(items, (item) => item.term.toLowerCase()), 'Begriff doppelt'),
});

/** @typedef {z.infer<typeof ContentSchema>} Content */

/**
 * Speichert die festen Inhalte einer Modulfassung und ersetzt dabei die bisherigen.
 * Handlungsziele müssen in der gespeicherten Beschreibung vorkommen.
 * @param {DatabaseSync} db
 * @param {unknown} data
 * @returns {{ written: number, terms: number }}
 */
export function saveContent(db, data) {
  const content = ContentSchema.parse(data);
  const objectives = new Set(db.prepare(`
    SELECT o.number FROM objective o JOIN module_version m ON m.id = o.module_version_id
    WHERE m.number = ? AND m.version = ? AND m.language = 'de'
  `).all(content.module, content.version).map((row) => Number(row.number)));
  if (objectives.size === 0) throw new Error(`M${content.module} Version ${content.version} ist nicht importiert.`);
  const unknown = content.written.filter((task) => !objectives.has(task.objective));
  if (unknown.length > 0) {
    throw new Error(`Handlungsziel fehlt in M${content.module}: ${unknown.map((task) => `${task.key} → ${task.objective}`).join(', ')}`);
  }
  const insertTask = db.prepare(`
    INSERT INTO written_task (module_number, module_version, key, objective_number, prompt, model_answer, key_points)
    VALUES (?, ?, ?, ?, ?, ?, ?)`);
  const insertTerm = db.prepare(`
    INSERT INTO term (module_number, module_version, key, term, abbreviation, explanation) VALUES (?, ?, ?, ?, ?, ?)`);
  db.exec('BEGIN');
  try {
    for (const table of ['written_task', 'term']) {
      db.prepare(`DELETE FROM ${table} WHERE module_number = ? AND module_version = ?`).run(content.module, content.version);
    }
    for (const task of content.written) {
      insertTask.run(content.module, content.version, task.key, task.objective, task.prompt, task.modelAnswer, JSON.stringify(task.keyPoints));
    }
    for (const item of content.terms) insertTerm.run(content.module, content.version, item.key, item.term, item.abbreviation, item.explanation);
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
  return { written: content.written.length, terms: content.terms.length };
}

/**
 * Wie viele schriftliche Aufgaben und Begriffe gibt es? (Das Dashboard zeigt nur, was da ist.)
 * @param {DatabaseSync} db
 * @param {{ number: string, version: number }} module
 */
export function contentCounts(db, { number, version }) {
  const row = db.prepare(`
    SELECT (SELECT count(*) FROM written_task WHERE module_number = ?1 AND module_version = ?2) AS written,
      (SELECT count(*) FROM term WHERE module_number = ?1 AND module_version = ?2) AS terms
  `).get(number, version);
  return { written: Number(row?.written), terms: Number(row?.terms) };
}

/**
 * Schriftliche Aufgaben, nach Handlungsziel geordnet.
 * @param {DatabaseSync} db
 * @param {{ number: string, version: number }} module
 */
export function writtenTasks(db, { number, version }) {
  return db.prepare('SELECT * FROM written_task WHERE module_number = ? AND module_version = ? ORDER BY objective_number, id')
    .all(number, version).map((row) => ({
      key: String(row.key),
      objective: Number(row.objective_number),
      prompt: String(row.prompt),
      modelAnswer: String(row.model_answer),
      keyPoints: /** @type {string[]} */ (JSON.parse(String(row.key_points))),
    }));
}

/**
 * Begriffe, alphabetisch (Umlaute wie im Deutschen).
 * @param {DatabaseSync} db
 * @param {{ number: string, version: number }} module
 */
export function moduleTerms(db, { number, version }) {
  return db.prepare('SELECT * FROM term WHERE module_number = ? AND module_version = ?').all(number, version)
    .map((row) => ({
      key: String(row.key),
      term: String(row.term),
      abbreviation: row.abbreviation === null ? null : String(row.abbreviation),
      explanation: String(row.explanation),
    }))
    .sort((a, b) => a.term.localeCompare(b.term, 'de-CH', { sensitivity: 'base' }));
}
