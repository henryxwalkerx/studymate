// Datenbank von StudyMate: node:sqlite (synchron, im selben Prozess), eine Datei in app/var/.
// Eigene Tabellen entstehen über nummerierte Migrationen (PRAGMA user_version). Die Tabellen
// der Anmeldung legt Better Auth selbst an (server/auth.js).
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { APP_DIR, assertOutsideRealData } from './protect-lernfluss.js';

export const DEFAULT_DB_FILE = path.join(APP_DIR, 'var', 'studymate.db');

/**
 * @typedef {object} Migration
 * @property {number} version fortlaufend ab 1
 * @property {string} name
 * @property {(db: DatabaseSync) => void} up
 */

/**
 * Öffnet (oder erstellt) die Datenbank mit sicheren Grundeinstellungen.
 * @param {string} file Pfad oder ':memory:'
 * @returns {DatabaseSync}
 */
export function openDatabase(file) {
  if (file !== ':memory:') {
    // Die StudyMate-Datenbank darf nie im Datenordner von Lernfluss liegen
    assertOutsideRealData(file);
    fs.mkdirSync(path.dirname(path.resolve(file)), { recursive: true });
  }
  const db = new DatabaseSync(file);
  db.exec('PRAGMA foreign_keys = ON');
  db.exec('PRAGMA busy_timeout = 5000');
  if (file !== ':memory:') db.exec('PRAGMA journal_mode = WAL');
  return db;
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
