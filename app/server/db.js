// Datenbank von StudyMate: node:sqlite (synchron, im selben Prozess), eine Datei in app/var/.
// Eigene Tabellen entstehen über nummerierte Migrationen (PRAGMA user_version). Die Tabellen
// der Anmeldung legt Better Auth selbst an (server/auth.js).
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { APP_DIR, assertOutsideRealData, resolveReal } from './protect-lernfluss.js';

export const DEFAULT_DB_FILE = path.join(APP_DIR, 'var', 'studymate.db');

/**
 * @typedef {object} Migration
 * @property {number} version fortlaufend ab 1
 * @property {string} name
 * @property {(db: DatabaseSync) => void} up
 */

/**
 * Öffnet (oder erstellt) die Datenbank mit sicheren Grundeinstellungen. Ordner und Datei sind
 * nur für dich lesbar (0700/0600), weil sie Schuladressen und Lernstände enthalten.
 * @param {string} file Pfad oder ':memory:'
 * @returns {DatabaseSync}
 */
export function openDatabase(file) {
  if (file === ':memory:') return configure(new DatabaseSync(':memory:'));
  // SQLite deutet «file:…» als URI mit eigenen Regeln; nur gewöhnliche Pfade sind erlaubt
  if (/^file:/i.test(file)) throw new Error(`Abbruch: SQLite-URIs sind nicht erlaubt (${file}).`);
  // Geprüft wird der aufgelöste Pfad, und genau dieser geht an SQLite
  const resolved = resolveReal(file);
  assertOutsideRealData(resolved);
  fs.mkdirSync(path.dirname(resolved), { recursive: true, mode: 0o700 });
  const db = configure(new DatabaseSync(resolved));
  db.exec('PRAGMA journal_mode = WAL');
  for (const suffix of ['', '-wal', '-shm']) {
    try {
      fs.chmodSync(`${resolved}${suffix}`, 0o600);
    } catch {
      // -wal/-shm entstehen erst beim ersten Schreiben
    }
  }
  return db;
}

/**
 * @param {DatabaseSync} db
 */
function configure(db) {
  db.exec('PRAGMA foreign_keys = ON');
  // Gelöschte Inhalte (z. B. Text und Fragen eines Arbeitsblatts) werden überschrieben, statt in
  // freien Seiten der Datei liegen zu bleiben
  db.exec('PRAGMA secure_delete = ON');
  db.exec('PRAGMA busy_timeout = 5000');
  return db;
}

/**
 * Nach dem Löschen von Personendaten: Mit WAL landen Änderungen zuerst in der -wal-Datei, und
 * secure_delete überschreibt erst beim Checkpoint. TRUNCATE schreibt alles in die Datenbank,
 * überschreibt dabei die gelöschten Seiten und leert die -wal-Datei.
 * @param {DatabaseSync} db
 */
export function scrubDeleted(db) {
  try {
    db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
  } catch {
    // Datenbank im Speicher (Tests) oder gerade beschäftigt: beim nächsten Mal
  }
}

/**
 * Führt alle noch offenen Migrationen aus, jede in einer eigenen Transaktion.
 * @param {DatabaseSync} db
 * @param {Migration[]} migrations
 * @returns {number[]} ausgeführte Versionen
 */
export function migrate(db, migrations) {
  const expected = migrations.map((_, index) => index + 1);
  const actual = migrations.map((m) => m.version);
  if (actual.join() !== expected.join()) {
    throw new Error(`Migrationen müssen lückenlos ab 1 nummeriert sein, gefunden: ${actual.join(', ')}`);
  }
  const current = Number(/** @type {{ user_version: number }} */ (db.prepare('PRAGMA user_version').get()).user_version);
  if (current > migrations.length) {
    throw new Error(`Die Datenbank (Version ${current}) ist neuer als dieser Code (${migrations.length}).`);
  }
  /** @type {number[]} */
  const applied = [];
  for (const migration of migrations.slice(current)) {
    db.exec('BEGIN');
    try {
      migration.up(db);
      db.exec(`PRAGMA user_version = ${migration.version}`);
      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      throw new Error(`Migration ${migration.version} (${migration.name}) fehlgeschlagen: ${error instanceof Error ? error.message : error}`,
        { cause: error });
    }
    applied.push(migration.version);
  }
  return applied;
}
