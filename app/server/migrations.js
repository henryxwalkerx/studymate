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
  {
    version: 2,
    name: 'Übungsfragen, Runden, Antwortprotokoll, Stand pro Frage',
    up: (db) => db.exec(`
      -- Übungsfragen: Multiple Choice mit 4 Optionen, genau eine richtig. Bezug über Modulnummer,
      -- Version und Nummer des Handlungsziels; das bleibt stabil, wenn eine Modulbeschreibung neu
      -- importiert wird (die IDs der Handlungsziele ändern sich dabei). Fragen werden nie gelöscht,
      -- nur zurückgezogen: Antworten und Stände hängen an ihnen.
      CREATE TABLE question (
        id INTEGER PRIMARY KEY,
        source_key TEXT NOT NULL UNIQUE,
        source TEXT NOT NULL CHECK (source IN ('dev', 'ai', 'sheet')),
        reviewed INTEGER NOT NULL CHECK (reviewed IN (0, 1)),
        module_number TEXT NOT NULL CHECK (length(module_number) = 3),
        module_version INTEGER NOT NULL CHECK (module_version >= 1),
        objective_number INTEGER NOT NULL CHECK (objective_number >= 1),
        language TEXT NOT NULL CHECK (language IN ('de', 'en')),
        prompt TEXT NOT NULL,
        options TEXT NOT NULL,
        correct_option INTEGER NOT NULL CHECK (correct_option BETWEEN 0 AND 3),
        explanation TEXT NOT NULL,
        hint TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        retired_at TEXT
      ) STRICT;
      CREATE INDEX question_module ON question (module_number, module_version, objective_number);

      -- Eine Übungsrunde einer Person, optional nur für ein Handlungsziel
      CREATE TABLE practice_round (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL REFERENCES "user" (id) ON DELETE CASCADE,
        module_number TEXT NOT NULL CHECK (length(module_number) = 3),
        module_version INTEGER NOT NULL CHECK (module_version >= 1),
        objective_number INTEGER CHECK (objective_number IS NULL OR objective_number >= 1),
        created_at TEXT NOT NULL,
        finished_at TEXT
      ) STRICT;
      CREATE INDEX practice_round_user ON practice_round (user_id, module_number);

      -- Fragen einer Runde in fester Reihenfolge; Wiederholungen kommen hinten dazu.
      -- option_order: angezeigte Reihenfolge als Indizes in question.options, z. B. [2,0,3,1]
      CREATE TABLE round_item (
        round_id TEXT NOT NULL REFERENCES practice_round (id) ON DELETE CASCADE,
        position INTEGER NOT NULL CHECK (position >= 0),
        question_id INTEGER NOT NULL REFERENCES question (id),
        is_retry INTEGER NOT NULL CHECK (is_retry IN (0, 1)),
        option_order TEXT NOT NULL,
        PRIMARY KEY (round_id, position)
      ) STRICT;

      -- Antwortprotokoll: Grundlage für Stufen, Fortschritt, Trefferquote und Tage in Folge.
      -- client_id kommt vom Browser: Eine wiederholt gesendete Antwort zählt nur einmal.
      CREATE TABLE answer (
        id INTEGER PRIMARY KEY,
        user_id TEXT NOT NULL REFERENCES "user" (id) ON DELETE CASCADE,
        client_id TEXT NOT NULL,
        round_id TEXT NOT NULL REFERENCES practice_round (id) ON DELETE CASCADE,
        position INTEGER NOT NULL CHECK (position >= 0),
        question_id INTEGER NOT NULL REFERENCES question (id),
        chosen_option INTEGER NOT NULL CHECK (chosen_option BETWEEN 0 AND 3),
        correct INTEGER NOT NULL CHECK (correct IN (0, 1)),
        stage_before INTEGER NOT NULL CHECK (stage_before BETWEEN 0 AND 2),
        stage_after INTEGER NOT NULL CHECK (stage_after BETWEEN 0 AND 2),
        repeat_added INTEGER NOT NULL CHECK (repeat_added IN (0, 1)),
        answered_at TEXT NOT NULL,
        UNIQUE (user_id, client_id),
        UNIQUE (round_id, position)
      ) STRICT;
      CREATE INDEX answer_user_question ON answer (user_id, question_id);

      -- Stand einer Frage pro Person: 0 neu, 1 vertraut, 2 gemeistert. familiar_round ist die
      -- Runde, in der die Frage (zuletzt) vertraut wurde; «gemeistert» braucht eine spätere Runde.
      CREATE TABLE question_state (
        user_id TEXT NOT NULL REFERENCES "user" (id) ON DELETE CASCADE,
        question_id INTEGER NOT NULL REFERENCES question (id),
        stage INTEGER NOT NULL CHECK (stage BETWEEN 0 AND 2),
        familiar_round TEXT,
        misses INTEGER NOT NULL DEFAULT 0 CHECK (misses >= 0),
        updated_at TEXT NOT NULL,
        PRIMARY KEY (user_id, question_id)
      ) STRICT;
    `),
  },
  {
    version: 3,
    name: 'Abgebrochene Runden',
    up: (db) => db.exec(`
      -- Pro Person und Modul gibt es höchstens eine offene Runde. Wer eine andere Auswahl startet,
      -- bricht die offene ab: ohne Antworten wird sie gelöscht, sonst bleibt sie als abgebrochen
      -- stehen (zählt nicht als beendet, z. B. für «gemeistert erst in einer späteren Runde»).
      ALTER TABLE practice_round ADD COLUMN abandoned_at TEXT;
    `),
  },
  {
    version: 4,
    name: "«I don't know» und Auffrischung gemeisterter Fragen",
    up: (db) => {
      db.exec(`
      -- «I don't know»: Antwort ohne gewählte Option (chosen_option NULL), zählt als falsch.
      -- SQLite kann NOT NULL und CHECK nicht lockern, deshalb wird die Tabelle neu angelegt.
      -- Keine andere Tabelle verweist auf answer; die Fremdschlüssel bleiben eingeschaltet.
      CREATE TABLE answer_new (
        id INTEGER PRIMARY KEY,
        user_id TEXT NOT NULL REFERENCES "user" (id) ON DELETE CASCADE,
        client_id TEXT NOT NULL,
        round_id TEXT NOT NULL REFERENCES practice_round (id) ON DELETE CASCADE,
        position INTEGER NOT NULL CHECK (position >= 0),
        question_id INTEGER NOT NULL REFERENCES question (id),
        chosen_option INTEGER CHECK (chosen_option IS NULL OR chosen_option BETWEEN 0 AND 3),
        correct INTEGER NOT NULL CHECK (correct IN (0, 1)),
        stage_before INTEGER NOT NULL CHECK (stage_before BETWEEN 0 AND 2),
        stage_after INTEGER NOT NULL CHECK (stage_after BETWEEN 0 AND 2),
        repeat_added INTEGER NOT NULL CHECK (repeat_added IN (0, 1)),
        answered_at TEXT NOT NULL,
        UNIQUE (user_id, client_id),
        UNIQUE (round_id, position),
        CHECK (chosen_option IS NOT NULL OR correct = 0)
      ) STRICT;
      `);
      // Nur kopieren, wenn es Antworten gibt: Auf einer frischen Datenbank fehlt die Tabelle «user»
      // von Better Auth noch, und SQLite prüft Fremdschlüssel schon beim Vorbereiten des INSERT.
      if (Number(db.prepare('SELECT count(*) AS n FROM answer').get()?.n) > 0) {
        db.exec(`
          INSERT INTO answer_new (id, user_id, client_id, round_id, position, question_id, chosen_option, correct,
            stage_before, stage_after, repeat_added, answered_at)
          SELECT id, user_id, client_id, round_id, position, question_id, chosen_option, correct,
            stage_before, stage_after, repeat_added, answered_at FROM answer;
        `);
      }
      db.exec(`
      DROP TABLE answer;
      ALTER TABLE answer_new RENAME TO answer;
      CREATE INDEX answer_user_question ON answer (user_id, question_id);

      -- Gemeisterte Fragen kommen zur Auffrischung wieder (in der Runde als «Review» gekennzeichnet)
      ALTER TABLE round_item ADD COLUMN is_review INTEGER NOT NULL DEFAULT 0 CHECK (is_review IN (0, 1));
      `);
    },
  },
  {
    version: 5,
    name: 'Arbeitsblätter',
    up: (db) => db.exec(`
      -- Hochgeladene Arbeitsblätter, privat pro Person (nur Konten, keine Gäste). Die Datei liegt
      -- unter <uploads>/<user_id>/<id>. status: received, bis das Lesen angeschlossen ist (Schritt
      -- 10); die übrigen Werte sind für die Verarbeitung dort schon vorgesehen.
      CREATE TABLE sheet (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL REFERENCES "user" (id) ON DELETE CASCADE,
        module_number TEXT NOT NULL CHECK (length(module_number) = 3),
        module_version INTEGER NOT NULL CHECK (module_version >= 1),
        file_name TEXT NOT NULL,
        kind TEXT NOT NULL CHECK (kind IN ('pdf', 'docx', 'text', 'image')),
        size INTEGER NOT NULL CHECK (size BETWEEN 1 AND 20971520),
        sha256 TEXT NOT NULL,
        status TEXT NOT NULL CHECK (status IN ('received', 'reading', 'matching', 'writing', 'ready', 'failed')),
        error TEXT,
        created_at TEXT NOT NULL,
        UNIQUE (user_id, module_number, module_version, sha256)
      ) STRICT;
      CREATE INDEX sheet_user_module ON sheet (user_id, module_number, module_version);
    `),
  },
  {
    version: 6,
    name: 'KI: Jobs, Protokoll der Aufrufe, Meldungen zu Fragen',
    up: (db) => db.exec(`
      -- Lange Arbeiten (KI-Aufgaben eines Moduls, später Arbeitsblätter). Höchstens ein aktiver
      -- Job je Art und Ziel; requested_by: wer ihn gestartet hat (Quote pro Person)
      CREATE TABLE job (
        id INTEGER PRIMARY KEY,
        kind TEXT NOT NULL CHECK (kind IN ('generate', 'sheet')),
        target_key TEXT NOT NULL,
        status TEXT NOT NULL CHECK (status IN ('queued', 'running', 'done', 'failed')),
        step TEXT,
        done INTEGER NOT NULL DEFAULT 0 CHECK (done >= 0),
        total INTEGER NOT NULL DEFAULT 0 CHECK (total >= 0),
        error TEXT,
        attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
        next_attempt_at TEXT,
        requested_by TEXT REFERENCES "user" (id) ON DELETE CASCADE,
        heartbeat_at TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      ) STRICT;
      CREATE UNIQUE INDEX job_active ON job (kind, target_key) WHERE status IN ('queued', 'running');
      CREATE INDEX job_status ON job (status, next_attempt_at);

      -- Ein KI-Aufruf: Modell, effort, Prompt-Version, Tokens, geschätzte Kosten (ohne Inhalte)
      CREATE TABLE generation (
        id INTEGER PRIMARY KEY,
        job_id INTEGER REFERENCES job (id) ON DELETE SET NULL,
        kind TEXT NOT NULL,
        target_key TEXT NOT NULL,
        objective_number INTEGER,
        model TEXT NOT NULL,
        effort TEXT NOT NULL,
        prompt_version TEXT NOT NULL,
        input_tokens INTEGER,
        output_tokens INTEGER,
        cache_read_tokens INTEGER,
        cache_write_tokens INTEGER,
        cost_usd_est REAL NOT NULL DEFAULT 0 CHECK (cost_usd_est >= 0),
        duration_ms INTEGER,
        stop_reason TEXT,
        outcome TEXT NOT NULL,
        created_at TEXT NOT NULL
      ) STRICT;
      CREATE INDEX generation_created ON generation (created_at);

      -- «Report a problem» zu einer Frage
      CREATE TABLE report (
        id INTEGER PRIMARY KEY,
        user_id TEXT NOT NULL REFERENCES "user" (id) ON DELETE CASCADE,
        question_id INTEGER NOT NULL REFERENCES question (id),
        reason TEXT NOT NULL CHECK (reason IN ('wrong_answer', 'unclear', 'other')),
        created_at TEXT NOT NULL,
        resolved_at TEXT,
        UNIQUE (user_id, question_id)
      ) STRICT;
    `),
  },
  {
    version: 7,
    name: 'Fragen aus Arbeitsblättern',
    up: (db) => db.exec(`
      -- Private Fragen aus einem Arbeitsblatt: nur für ihre Besitzerin oder ihren Besitzer.
      -- NULL = geteilt (Entwicklungs- und KI-Fragen des Moduls)
      ALTER TABLE question ADD COLUMN owner_user_id TEXT REFERENCES "user" (id) ON DELETE CASCADE;
      ALTER TABLE question ADD COLUMN sheet_id TEXT REFERENCES sheet (id) ON DELETE SET NULL;
      CREATE INDEX question_owner ON question (owner_user_id) WHERE owner_user_id IS NOT NULL;

      -- Verarbeitung eines Blatts: Seiten, passende Handlungsziele (JSON), Zahl der Fragen; das
      -- Original wird nach dem Lesen gelöscht (F13, Standard)
      ALTER TABLE sheet ADD COLUMN page_count INTEGER;
      ALTER TABLE sheet ADD COLUMN matched_objectives TEXT;
      ALTER TABLE sheet ADD COLUMN question_count INTEGER;
      ALTER TABLE sheet ADD COLUMN original_deleted INTEGER NOT NULL DEFAULT 0 CHECK (original_deleted IN (0, 1));

      -- Gelesener Text eines Blatts; verschwindet mit dem Blatt
      CREATE TABLE sheet_text (
        sheet_id TEXT PRIMARY KEY REFERENCES sheet (id) ON DELETE CASCADE,
        text TEXT NOT NULL
      ) STRICT;

      -- Einträge offener Runden, die mit einem gelöschten Blatt verschwanden: Eine späte Antwort
      -- darauf bekommt eine ehrliche Meldung statt «schon beantwortet»
      CREATE TABLE round_item_removed (
        round_id TEXT NOT NULL REFERENCES practice_round (id) ON DELETE CASCADE,
        position INTEGER NOT NULL,
        PRIMARY KEY (round_id, position)
      ) STRICT;
    `),
  },
  {
    version: 8,
    name: 'Indizes für Jobs',
    up: (db) => db.exec(`
      -- Neuester Job eines Ziels (Zustand auf dem Dashboard und in der Liste der Blätter) und Quoten
      -- pro Person ohne Durchsuchen der ganzen Tabelle
      CREATE INDEX job_target ON job (kind, target_key, id);
      CREATE INDEX job_requester ON job (requested_by, kind, created_at);
    `),
  },
  {
    version: 9,
    name: 'Feste Inhalte: schriftliche Aufgaben und Begriffe',
    up: (db) => db.exec(`
      -- Schriftliche Aufgaben mit Musterlösung; key_points (JSON): Punkte zum Selbstprüfen
      CREATE TABLE written_task (
        id INTEGER PRIMARY KEY,
        module_number TEXT NOT NULL CHECK (length(module_number) = 3),
        module_version INTEGER NOT NULL CHECK (module_version >= 1),
        key TEXT NOT NULL,
        objective_number INTEGER NOT NULL CHECK (objective_number >= 1),
        prompt TEXT NOT NULL,
        model_answer TEXT NOT NULL,
        key_points TEXT NOT NULL,
        UNIQUE (module_number, module_version, key)
      ) STRICT;

      -- Wichtigste Begriffe eines Moduls; abbreviation NULL: keine übliche Abkürzung
      CREATE TABLE term (
        id INTEGER PRIMARY KEY,
        module_number TEXT NOT NULL CHECK (length(module_number) = 3),
        module_version INTEGER NOT NULL CHECK (module_version >= 1),
        key TEXT NOT NULL,
        term TEXT NOT NULL,
        abbreviation TEXT,
        explanation TEXT NOT NULL,
        UNIQUE (module_number, module_version, key)
      ) STRICT;
    `),
  },
  {
    version: 10,
    name: 'Englische Fassung von Titeln, Handlungszielen und festen Inhalten',
    up: (db) => db.exec(`
      -- Die offizielle Beschreibung bleibt deutsch gespeichert; angezeigt wird die englische, wo es sie gibt
      ALTER TABLE module_version ADD COLUMN title_en TEXT;
      ALTER TABLE objective ADD COLUMN text_en TEXT;
      ALTER TABLE written_task ADD COLUMN language TEXT NOT NULL DEFAULT 'de' CHECK (language IN ('de', 'en'));
      ALTER TABLE term ADD COLUMN language TEXT NOT NULL DEFAULT 'de' CHECK (language IN ('de', 'en'));
    `),
  },
];
