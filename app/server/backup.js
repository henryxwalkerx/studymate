// Datensicherung und Wiederherstellung (Vorbereitung für den Betrieb, Plan Schritt 11):
// - Sicherung: Datenbank über backup() von node:sqlite (auch während StudyMate läuft, in sich
//   stimmig) plus die Dateien der Arbeitsblätter, in einen neuen Ordner studymate-<Zeit>/ mit
//   manifest.json. Ordner 0700, Dateien 0600: Die Sicherung enthält Personendaten. Verschlüsseln
//   und ausser Haus bringen gehört zum Betrieb (Plan Schritt 11), nicht hierher.
// - Wiederherstellung: nur bei gestopptem StudyMate und nur aus einer Datenbank von StudyMate.
//   Die bisherige Datenbank (samt -wal) und Ablage bleiben im Ordner «before-restore-<Zeit>»
//   daneben liegen; nichts wird überschrieben.
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync, backup } from 'node:sqlite';
import { APP_DIR, LERNFLUSS_DIR, assertOutsideRealData, resolveReal } from './protect-lernfluss.js';

/** @param {Date} now */
const stampOf = (now) => now.toISOString().replace(/[:.]/g, '-');

/**
 * Setzt Rechte rekursiv: Ordner 0700, Dateien 0600.
 * @param {string} target
 */
function lockDown(target) {
  const stat = fs.statSync(target);
  if (stat.isDirectory()) {
    fs.chmodSync(target, 0o700);
    for (const entry of fs.readdirSync(target)) lockDown(path.join(target, entry));
  } else {
    fs.chmodSync(target, 0o600);
  }
}

/**
 * @param {string} dir
 * @returns {number}
 */
function countFiles(dir) {
  if (!fs.existsSync(dir)) return 0;
  return fs.readdirSync(dir, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile()).length;
}

/**
 * Legt eine Sicherung an.
 * @param {object} options
 * @param {DatabaseSync} options.db offene Datenbank von StudyMate
 * @param {string} options.uploadsDir
 * @param {string} options.targetDir Ordner, in dem der Sicherungsordner entsteht
 * @param {Date} [options.now]
 * @returns {Promise<{ dir: string, manifest: Record<string, unknown> }>}
 */
export async function createBackup({ db, uploadsDir, targetDir, now = new Date() }) {
  assertOutsideRealData(targetDir);
  // Nie ins Repository (Dateien ohne Endung fängt weder .gitignore noch der pre-commit-Hook):
  // im Projekt nur unter local/ oder app/var/, beide ausgeschlossen
  const target = resolveReal(targetDir);
  const inside = (/** @type {string} */ dir) => target === dir || target.startsWith(`${dir}${path.sep}`);
  const repo = resolveReal(LERNFLUSS_DIR);
  if (inside(repo) && !inside(resolveReal(path.join(LERNFLUSS_DIR, 'local'))) && !inside(resolveReal(path.join(APP_DIR, 'var')))) {
    throw new Error(`Sicherungen gehören nicht ins Projekt (${repo}); im Projekt nur unter local/ oder app/var/.`);
  }
  fs.mkdirSync(targetDir, { recursive: true, mode: 0o700 });
  const dir = path.join(targetDir, `studymate-${stampOf(now)}`);
  fs.mkdirSync(dir, { mode: 0o700 });
  await backup(db, path.join(dir, 'studymate.db'));
  if (fs.existsSync(uploadsDir)) fs.cpSync(uploadsDir, path.join(dir, 'uploads'), { recursive: true });
  const schema = Number(db.prepare('PRAGMA user_version').get()?.user_version);
  // Auch ältere Datenbanken (vor den Arbeitsblättern) lassen sich sichern
  const tables = new Set(db.prepare("SELECT name FROM sqlite_schema WHERE type = 'table'").all().map((row) => String(row.name)));
  const count = (/** @type {string} */ table) => (tables.has(table) ? Number(db.prepare(`SELECT count(*) AS n FROM "${table}"`).get()?.n) : 0);
  const manifest = {
    createdAt: now.toISOString(),
    schemaVersion: schema,
    users: count('user'),
    sheets: count('sheet'),
    files: countFiles(path.join(dir, 'uploads')),
  };
  fs.writeFileSync(path.join(dir, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);
  lockDown(dir);
  return { dir, manifest };
}

/**
 * Stellt eine Sicherung wieder her (StudyMate muss gestoppt sein).
 * @param {object} options
 * @param {string} options.backupDir Sicherungsordner (mit manifest.json und studymate.db)
 * @param {string} options.dbFile Ziel-Datenbank
 * @param {string} options.uploadsDir Ziel-Ablage
 * @param {number} options.maxSchemaVersion neueste Migration dieses Codes
 * @param {Date} [options.now]
 * @returns {{ kept: string[], manifest: Record<string, unknown> }} kept: beiseitegelegte bisherige Daten
 *   (im Ordner before-restore-<Zeit> neben der Datenbank)
 */
export function restoreBackup({ backupDir, dbFile, uploadsDir, maxSchemaVersion, now = new Date() }) {
  assertOutsideRealData(dbFile);
  assertOutsideRealData(uploadsDir);
  const manifestFile = path.join(backupDir, 'manifest.json');
  const source = path.join(backupDir, 'studymate.db');
  if (!fs.existsSync(manifestFile) || !fs.existsSync(source)) throw new Error(`${backupDir} ist keine Sicherung von StudyMate (manifest.json oder studymate.db fehlt).`);
  const manifest = JSON.parse(fs.readFileSync(manifestFile, 'utf8'));
  // Die Sicherung muss sich öffnen lassen, eine Datenbank von StudyMate sein und darf nicht neuer
  // sein als dieser Code
  const leftovers = [`${source}-wal`, `${source}-shm`].filter((file) => !fs.existsSync(file));
  const check = new DatabaseSync(source, { readOnly: true });
  try {
    const ok = check.prepare('PRAGMA quick_check').get();
    if (ok?.quick_check !== 'ok') throw new Error('Die gesicherte Datenbank ist beschädigt.');
    const version = Number(check.prepare('PRAGMA user_version').get()?.user_version);
    if (version > maxSchemaVersion) throw new Error(`Die Sicherung ist neuer (Schema ${version}) als dieser Code (Schema ${maxSchemaVersion}).`);
    const tables = new Set(check.prepare("SELECT name FROM sqlite_schema WHERE type = 'table'").all().map((row) => String(row.name)));
    const missing = ['user', 'session', 'module_version', 'question', 'answer'].filter((name) => !tables.has(name));
    if (version < 1 || missing.length > 0) throw new Error('Die Sicherung enthält keine Datenbank von StudyMate.');
  } finally {
    check.close();
    // Das Öffnen zum Prüfen kann -wal/-shm anlegen: die Sicherung so lassen, wie sie war
    for (const file of leftovers) fs.rmSync(file, { force: true });
  }
  // Bisheriges zusammen in einen eigenen Ordner, mit den ursprünglichen Namen: So gehören
  // Datenbank und -wal weiter zusammen (nach einem Absturz steht der letzte Stand nur im -wal)
  const keptDir = path.join(path.dirname(dbFile), `before-restore-${stampOf(now)}`);
  /** @type {string[]} */
  const kept = [];
  for (const file of [dbFile, `${dbFile}-wal`, `${dbFile}-shm`, uploadsDir]) {
    if (!fs.existsSync(file)) continue;
    fs.mkdirSync(keptDir, { recursive: true, mode: 0o700 });
    const target = path.join(keptDir, path.basename(file));
    fs.renameSync(file, target);
    kept.push(target);
  }
  fs.mkdirSync(path.dirname(dbFile), { recursive: true, mode: 0o700 });
  fs.copyFileSync(source, dbFile);
  fs.chmodSync(dbFile, 0o600);
  const uploads = path.join(backupDir, 'uploads');
  if (fs.existsSync(uploads)) {
    fs.cpSync(uploads, uploadsDir, { recursive: true });
    lockDown(uploadsDir);
  }
  return { kept, manifest };
}
