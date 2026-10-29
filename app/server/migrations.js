// Eigene Tabellen von StudyMate, nummeriert ab 1 (PRAGMA user_version).
// Die Tabellen der Anmeldung (user, session, account, verification) legt Better Auth selbst an.
// Neue Migrationen nur anhängen, nie bestehende ändern.

/** @type {import('./db.js').Migration[]} */
export const MIGRATIONS = [
  {
    version: 1,
    name: 'Module, Handlungsziele, Kenntnisse, meine Module',
    up: (db) => db.exec(`
      -- Eine Modulbeschreibung (Modulidentifikation) in einer Version und Sprache
      CREATE TABLE module_version (
        id INTEGER PRIMARY KEY,
        number TEXT NOT NULL CHECK (length(number) = 3),
        version INTEGER NOT NULL CHECK (version >= 1),
        version_label TEXT NOT NULL,
        language TEXT NOT NULL CHECK (language IN ('de', 'fr', 'it')),
        title TEXT NOT NULL,
        competence TEXT NOT NULL,
        competence_field TEXT,
        object TEXT,
        published TEXT,
        source_file TEXT NOT NULL,
        source_sha256 TEXT NOT NULL,
        imported_at TEXT NOT NULL,
        warnings TEXT NOT NULL DEFAULT '[]',
        UNIQUE (number, version, language)
      ) STRICT;

      CREATE TABLE objective (
        id INTEGER PRIMARY KEY,
        module_version_id INTEGER NOT NULL REFERENCES module_version (id) ON DELETE CASCADE,
        number INTEGER NOT NULL CHECK (number >= 1),
        text TEXT NOT NULL,
        UNIQUE (module_version_id, number)
      ) STRICT;

      -- Handlungsnotwendige Kenntnisse (nur in älteren Versionen vorhanden)
      CREATE TABLE knowledge (
        id INTEGER PRIMARY KEY,
        objective_id INTEGER NOT NULL REFERENCES objective (id) ON DELETE CASCADE,
        number TEXT NOT NULL,
        text TEXT NOT NULL
      ) STRICT;
      CREATE INDEX knowledge_objective ON knowledge (objective_id);

      -- Module einer Person (Konto oder Gast) mit ihrem nächsten Prüfungsdatum
      CREATE TABLE user_module (
        user_id TEXT NOT NULL REFERENCES "user" (id) ON DELETE CASCADE,
        module_number TEXT NOT NULL CHECK (length(module_number) = 3),
        exam_date TEXT CHECK (exam_date IS NULL OR exam_date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
        last_opened_at TEXT NOT NULL,
        PRIMARY KEY (user_id, module_number)
      ) STRICT;
    `),
  },
];
