// Datenzugriff für Module: gelesene Modulbeschreibungen speichern und abrufen, dazu «meine
// Module» einer Person (Konto oder Gast) mit Prüfungsdatum.

/** @typedef {import('node:sqlite').DatabaseSync} DatabaseSync */
/** @typedef {import('./parse.js').ModuleDescription} ModuleDescription */

/**
 * Speichert eine Modulbeschreibung; eine ältere Fassung derselben Version und Sprache wird ersetzt.
 * @param {DatabaseSync} db
 * @param {ModuleDescription} module
 * @param {{ sourceFile: string, sourceSha256: string, importedAt?: string }} source
 * @returns {number} ID der Modulversion
 */
export function saveModule(db, module, { sourceFile, sourceSha256, importedAt = new Date().toISOString() }) {
  db.exec('BEGIN');
  try {
    db.prepare('DELETE FROM module_version WHERE number = ? AND version = ? AND language = ?')
      .run(module.number, module.version, module.language);
    const { lastInsertRowid } = db.prepare(`
      INSERT INTO module_version (number, version, version_label, language, title, competence, competence_field,
        object, published, source_file, source_sha256, imported_at, warnings)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(module.number, module.version, module.versionLabel, module.language, module.title, module.competence,
      module.competenceField, module.object, module.published, sourceFile, sourceSha256, importedAt,
      JSON.stringify(module.warnings));
    const insertObjective = db.prepare('INSERT INTO objective (module_version_id, number, text) VALUES (?, ?, ?)');
    const insertKnowledge = db.prepare('INSERT INTO knowledge (objective_id, number, text) VALUES (?, ?, ?)');
    for (const objective of module.objectives) {
      const { lastInsertRowid: objectiveId } = insertObjective.run(lastInsertRowid, objective.number, objective.text);
      for (const item of objective.knowledge) insertKnowledge.run(objectiveId, item.number, item.text);
    }
    db.exec('COMMIT');
    return Number(lastInsertRowid);
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

/**
 * @typedef {object} StoredModule
 * @property {string} number
 * @property {number} version
 * @property {string} versionLabel
 * @property {string} language Sprache der offiziellen Beschreibung
 * @property {'de' | 'en'} textLanguage Sprache von title und objectives: Englisch, wo es eine Übersetzung gibt
 * @property {string} title
 * @property {string} competence
 * @property {string | null} published
 * @property {string} importedAt
 * @property {Array<{ number: number, text: string }>} objectives
 */

/**
 * Lädt eine gespeicherte Modulbeschreibung (ohne Kenntnisse; die braucht erst die KI).
 * @param {DatabaseSync} db
 * @param {string} number
 * @param {number} version
 * @param {string} [language]
 * @returns {StoredModule | null}
 */
export function getModule(db, number, version, language = 'de') {
  const row = /** @type {Record<string, any> | undefined} */ (db.prepare(`
    SELECT id, number, version, version_label, language, coalesce(title_en, title) AS title, title_en IS NOT NULL AS translated,
      competence, published, imported_at
    FROM module_version WHERE number = ? AND version = ? AND language = ?
  `).get(number, version, language));
  if (!row) return null;
  const objectives = /** @type {Array<{ number: number, text: string }>} */ (db.prepare(
    'SELECT number, coalesce(text_en, text) AS text FROM objective WHERE module_version_id = ? ORDER BY number',
  ).all(row.id));
  return {
    number: row.number,
    version: row.version,
    versionLabel: row.version_label,
    language: row.language,
    textLanguage: row.translated ? 'en' : 'de',
    title: row.title,
    competence: row.competence,
    published: row.published,
    importedAt: row.imported_at,
    objectives: objectives.map((objective) => ({ number: Number(objective.number), text: String(objective.text) })),
  };
}

/**
 * Merkt sich, dass eine Person ein Modul geöffnet hat («My modules»).
 * @param {DatabaseSync} db
 * @param {string} userId
 * @param {string} number
 * @param {string} [now]
 */
export function touchMyModule(db, userId, number, now = new Date().toISOString()) {
  db.prepare(`
    INSERT INTO user_module (user_id, module_number, last_opened_at) VALUES (?, ?, ?)
    ON CONFLICT (user_id, module_number) DO UPDATE SET last_opened_at = excluded.last_opened_at
  `).run(userId, number, now);
}

/**
 * Setzt oder löscht das Prüfungsdatum (JJJJ-MM-TT oder null).
 * @param {DatabaseSync} db
 * @param {string} userId
 * @param {string} number
 * @param {string | null} examDate
 * @param {string} [now]
 */
export function setExamDate(db, userId, number, examDate, now = new Date().toISOString()) {
  db.prepare(`
    INSERT INTO user_module (user_id, module_number, exam_date, last_opened_at) VALUES (?, ?, ?, ?)
    ON CONFLICT (user_id, module_number) DO UPDATE SET exam_date = excluded.exam_date
  `).run(userId, number, examDate, now);
}

/**
 * @param {DatabaseSync} db
 * @param {string} userId
 * @param {string} number
 * @returns {string | null}
 */
export function getExamDate(db, userId, number) {
  const row = /** @type {{ exam_date: string | null } | undefined} */ (db.prepare(
    'SELECT exam_date FROM user_module WHERE user_id = ? AND module_number = ?',
  ).get(userId, number));
  return row?.exam_date ?? null;
}

/**
 * «My modules»: zuletzt geöffnete zuerst.
 * @param {DatabaseSync} db
 * @param {string} userId
 * @returns {Array<{ number: string, examDate: string | null, lastOpenedAt: string }>}
 */
export function listMyModules(db, userId) {
  const rows = /** @type {Array<{ module_number: string, exam_date: string | null, last_opened_at: string }>} */ (db.prepare(`
    SELECT module_number, exam_date, last_opened_at FROM user_module WHERE user_id = ? ORDER BY last_opened_at DESC
  `).all(userId));
  return rows.map((row) => ({ number: row.module_number, examDate: row.exam_date, lastOpenedAt: row.last_opened_at }));
}
