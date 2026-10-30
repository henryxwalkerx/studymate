import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { migrate, openDatabase } from '../server/db.js';
import { REAL_DATA_DIR, isInRealData } from '../server/protect-lernfluss.js';

/** @type {import('../server/db.js').Migration[]} */
const MIGRATIONS = [
  { version: 1, name: 'eins', up: (db) => db.exec('CREATE TABLE a (id INTEGER PRIMARY KEY) STRICT') },
  { version: 2, name: 'zwei', up: (db) => db.exec('CREATE TABLE b (id INTEGER PRIMARY KEY, a_id INTEGER REFERENCES a(id)) STRICT') },
];

test('Migrationen laufen der Reihe nach und nur einmal', () => {
  const db = openDatabase(':memory:');
  assert.deepEqual(migrate(db, MIGRATIONS), [1, 2]);
  assert.deepEqual(migrate(db, MIGRATIONS), []);
  const version = /** @type {{ user_version: number }} */ (db.prepare('PRAGMA user_version').get());
  assert.equal(version.user_version, 2);
});

test('Eine fehlgeschlagene Migration wird ganz zurückgerollt', () => {
  const db = openDatabase(':memory:');
  const broken = [...MIGRATIONS, {
    version: 3, name: 'kaputt', up: (/** @type {import('node:sqlite').DatabaseSync} */ d) => {
      d.exec('CREATE TABLE c (id INTEGER PRIMARY KEY)');
      d.exec('THIS IS NOT SQL');
    },
  }];
  assert.throws(() => migrate(db, broken), /Migration 3 \(kaputt\)/);
  const version = /** @type {{ user_version: number }} */ (db.prepare('PRAGMA user_version').get());
  assert.equal(version.user_version, 2);
  assert.equal(db.prepare("SELECT name FROM sqlite_master WHERE name = 'c'").get(), undefined);
});

test('Lücken in der Nummerierung und zu neue Datenbanken werden abgelehnt', () => {
  const db = openDatabase(':memory:');
  assert.throws(() => migrate(db, [MIGRATIONS[1]]), /lückenlos/);
  migrate(db, MIGRATIONS);
  assert.throws(() => migrate(db, [MIGRATIONS[0]]), /neuer als dieser Code/);
});

test('Fremdschlüssel sind eingeschaltet', () => {
  const db = openDatabase(':memory:');
  migrate(db, MIGRATIONS);
  assert.throws(() => db.prepare('INSERT INTO b (a_id) VALUES (99)').run(), /FOREIGN KEY/);
});

test('Datei-Datenbank: Ordner wird angelegt, WAL ist an', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'studymate-db-'));
  try {
    const db = openDatabase(path.join(dir, 'sub', 'test.db'));
    const mode = /** @type {{ journal_mode: string }} */ (db.prepare('PRAGMA journal_mode').get());
    assert.equal(mode.journal_mode, 'wal');
    db.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// Der Schutz selbst wird nur als reine Funktion geprüft: Ein Test darf nie versuchen, im echten
// Datenordner etwas anzulegen (bei einem kaputten Schutz entstünde dort sonst eine Datei).
test('Schutz der Datenbank: Pfade im Lernfluss-Datenordner werden erkannt, auch über Symlink und ..', () => {
  assert.equal(isInRealData(path.join(REAL_DATA_DIR, 'studymate.db')), true);
  assert.equal(isInRealData(path.join(REAL_DATA_DIR, 'x', '..', 'y.db')), true);
  const dir = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'studymate-db-link-'));
  try {
    if (fs.existsSync(REAL_DATA_DIR)) {
      fs.mkdirSync(path.join(dir, 'tief'));
      fs.symlinkSync(REAL_DATA_DIR, path.join(dir, 'tief', 'link'));
      assert.equal(isInRealData(path.join(dir, 'tief', 'link', 'neu.db')), true);
      assert.equal(isInRealData(path.join(dir, 'tief', 'link', 'x', '..', 'neu.db')), true);
    }
    assert.equal(isInRealData(path.join(dir, 'tief', 'normal.db')), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('SQLite-URIs («file:…») werden abgelehnt, bevor etwas geöffnet wird', () => {
  for (const uri of ['file:../data/x.db', 'FILE:/tmp/x.db', 'file:x.db?mode=memory']) {
    assert.throws(() => openDatabase(uri), /SQLite-URIs/, uri);
  }
});

test('Datei-Datenbank ist nur für dich lesbar (Ordner 0700, Datei 0600)', () => {
  const dir = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'studymate-db-mode-'));
  try {
    const file = path.join(dir, 'neu', 'test.db');
    const db = openDatabase(file);
    db.exec('CREATE TABLE t (x INTEGER)');
    db.close();
    assert.equal(fs.statSync(path.dirname(file)).mode & 0o777, 0o700);
    assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Migration 4: Antworten überstehen den Umbau, «I don\'t know» ist nur als falsche Antwort erlaubt', async () => {
  const { MIGRATIONS } = await import('../server/migrations.js');
  const dir = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'studymate-migration-'));
  try {
    const db = openDatabase(path.join(dir, 'm.db'));
    // Tabellen von Better Auth, auf die Migration 1 und 2 verweisen (hier nur das Nötigste)
    db.exec('CREATE TABLE "user" (id TEXT PRIMARY KEY)');
    migrate(db, MIGRATIONS.slice(0, 3));
    db.exec(`INSERT INTO "user" (id) VALUES ('u');
      INSERT INTO question (source_key, source, reviewed, module_number, module_version, objective_number, language, prompt, options,
        correct_option, explanation, hint, created_at, updated_at) VALUES ('k', 'dev', 0, '901', 2, 1, 'de', 'F', '["a","b","c","d"]', 0, 'E', NULL, 't', 't');
      INSERT INTO practice_round (id, user_id, module_number, module_version, created_at) VALUES ('r', 'u', '901', 2, 't');
      INSERT INTO round_item (round_id, position, question_id, is_retry, option_order) VALUES ('r', 0, 1, 0, '[0,1,2,3]');
      INSERT INTO answer (user_id, client_id, round_id, position, question_id, chosen_option, correct, stage_before, stage_after,
        repeat_added, answered_at) VALUES ('u', 'c', 'r', 0, 1, 2, 0, 0, 0, 0, 't');`);
    assert.deepEqual(migrate(db, MIGRATIONS.slice(0, 4)), [4]);
    assert.deepEqual({ ...db.prepare('SELECT client_id, chosen_option, correct FROM answer').get() }, { client_id: 'c', chosen_option: 2, correct: 0 });
    assert.equal(Number(db.prepare('SELECT is_review FROM round_item').get()?.is_review), 0);
    const insert = db.prepare(`INSERT INTO answer (user_id, client_id, round_id, position, question_id, chosen_option, correct, stage_before,
      stage_after, repeat_added, answered_at) VALUES ('u', ?, 'r', ?, 1, NULL, ?, 0, 0, 0, 't')`);
    assert.throws(() => insert.run('d1', 1, 1), /CHECK/, '«I don\'t know» kann nicht richtig sein');
    insert.run('d2', 1, 0);
    assert.ok(db.prepare("SELECT name FROM sqlite_schema WHERE type = 'index' AND name = 'answer_user_question'").get());
    db.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
