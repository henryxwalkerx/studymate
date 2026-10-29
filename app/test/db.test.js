import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { migrate, openDatabase } from '../server/db.js';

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

test('Im Lernfluss-Datenordner wird nie eine Datenbank angelegt', () => {
  const lernflussData = path.resolve(import.meta.dirname, '..', '..', 'data');
  assert.throws(() => openDatabase(path.join(lernflussData, 'studymate.db')), /Abbruch/);
  assert.throws(() => openDatabase(path.join(lernflussData, 'x', '..', 'y.db')), /Abbruch/);
});
