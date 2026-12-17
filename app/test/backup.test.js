// Datensicherung (Schritt 12): createBackup und restoreBackup direkt sowie «npm run backup» und
// «npm run restore» als eigene Prozesse auf Temp-Datenbanken. Geprüft werden Exit-Codes und
// Meldungen, Rechte (0700/0600), der Rundweg Sichern → Ändern → Wiederherstellen (Daten, Dateien und
// sogar die alte Session gelten wieder), das Beiseitelegen der bisherigen Daten und die Riegel:
// ohne --yes, bei belegtem Port, neueres Schema, beschädigte oder fremde Sicherung.
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { after, test } from 'node:test';
import { startServer } from '../server.js';
import { createBackup, restoreBackup } from '../server/backup.js';
import { readConfig } from '../server/config.js';
import { migrate, openDatabase } from '../server/db.js';
import { MIGRATIONS } from '../server/migrations.js';
import { saveModule } from '../server/modules/store.js';
import { saveQuestions } from '../server/practice/questions.js';
import { MODULE_901 } from './fixtures/module-901.js';
import { QUESTIONS_901 } from './fixtures/questions-901.js';
import { until } from './helpers/ai-fakes.js';
import { authClient } from './helpers/auth-client.js';
import { freePort, occupyPort, runTool } from './helpers/run-tool.js';
import { TEST_SECRET, cookiesFrom, request } from './helpers/test-server.js';

const scratch = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'studymate-backup-'));
after(() => fs.rmSync(scratch, { recursive: true, force: true }));
const SCHEMA = MIGRATIONS.length;

/** Rechte einer Datei als Oktalzahl @param {string} file */
const modeOf = (file) => (fs.statSync(file).mode & 0o777).toString(8);
/** @param {string} file */
const sha = (file) => createHash('sha256').update(fs.readFileSync(file)).digest('hex');

/**
 * Alle Dateien und Ordner unter dir mit Rechten (relativ), sortiert.
 * @param {string} dir
 */
const tree = (dir) => fs.readdirSync(dir, { recursive: true, encoding: 'utf8' }).sort()
  .map((rel) => `${rel} ${modeOf(path.join(dir, rel))}`);

/**
 * Inhalt einer Datenbank, unabhängig von Seiten und WAL: jede Tabelle als Zeilen. Lesend und
 * schreibend geöffnet: Nur so räumt SQLite -wal und -shm beim Schliessen wieder weg.
 * @param {string} file
 */
function dump(file) {
  const db = new DatabaseSync(file);
  try {
    /** @type {Record<string, unknown[]>} */
    const tables = {};
    for (const { name } of db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all()) {
      tables[String(name)] = db.prepare(`SELECT * FROM "${name}" ORDER BY rowid`).all().map((row) => ({ ...row }));
    }
    return { version: Number(db.prepare('PRAGMA user_version').get()?.user_version), tables };
  } finally {
    db.close();
  }
}

/**
 * Kleine Datenbank (ohne Better Auth, nur das Nötigste) mit Ablage, für die Riegel.
 * @param {string} name
 * @param {(db: DatabaseSync) => void} [fill]
 */
function smallSetup(name, fill = () => {}) {
  const dir = path.join(scratch, name);
  const dbFile = path.join(dir, 'live', 'studymate.db');
  const uploadsDir = path.join(dir, 'live', 'uploads');
  const db = openDatabase(dbFile);
  // Tabellen von Better Auth, auf die es ankommt (hier nur das Nötigste; Restore prüft, dass sie da sind)
  db.exec('CREATE TABLE "user" (id TEXT PRIMARY KEY); CREATE TABLE session (id TEXT PRIMARY KEY, "userId" TEXT)');
  migrate(db, MIGRATIONS);
  db.exec(`INSERT INTO "user" (id) VALUES ('person-a'), ('person-b')`);
  fs.mkdirSync(path.join(uploadsDir, 'person-a'), { recursive: true });
  fs.writeFileSync(path.join(uploadsDir, 'person-a', 'blatt-1'), 'Inhalt A');
  fill(db);
  return { dir, dbFile, uploadsDir, db, backups: path.join(dir, 'backups') };
}

/**
 * Zustand der Ziel-Daten, um «nichts geändert» zu prüfen: Dateien der Ordner mit Inhalt.
 * @param {string} dir
 */
const fingerprint = (dir) => fs.readdirSync(dir, { recursive: true, encoding: 'utf8' }).sort()
  .map((rel) => {
    const file = path.join(dir, rel);
    return fs.statSync(file).isFile() ? `${rel} ${sha(file)}` : `${rel}/`;
  });

test('createBackup: neuer Ordner mit Datenbank, Ablage und manifest.json; Ordner 0700, Dateien 0600; Inhalt gleich', async () => {
  const setup = smallSetup('erstellen');
  const now = new Date('2026-10-30T12:34:56.789Z');
  const { dir, manifest } = await createBackup({ db: setup.db, uploadsDir: setup.uploadsDir, targetDir: setup.backups, now });
  setup.db.close();
  assert.equal(dir, path.join(setup.backups, 'studymate-2026-10-30T12-34-56-789Z'));
  assert.deepEqual(manifest, { createdAt: now.toISOString(), schemaVersion: SCHEMA, users: 2, sheets: 0, files: 1 });
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8')), manifest);
  assert.equal(modeOf(setup.backups), '700');
  assert.equal(modeOf(dir), '700');
  assert.deepEqual(tree(dir), ['manifest.json 600', 'studymate.db 600', 'uploads 700', 'uploads/person-a 700', 'uploads/person-a/blatt-1 600']);
  assert.equal(fs.readFileSync(path.join(dir, 'uploads', 'person-a', 'blatt-1'), 'utf8'), 'Inhalt A');
  assert.deepEqual(dump(path.join(dir, 'studymate.db')), dump(setup.dbFile));

  // Ohne Ablage: Sicherung ohne uploads/
  const bare = smallSetup('ohne-ablage');
  fs.rmSync(bare.uploadsDir, { recursive: true });
  const second = await createBackup({ db: bare.db, uploadsDir: bare.uploadsDir, targetDir: bare.backups });
  bare.db.close();
  assert.equal(second.manifest.files, 0);
  assert.deepEqual(fs.readdirSync(second.dir).sort(), ['manifest.json', 'studymate.db']);
});

test('createBackup: Eine ältere Datenbank (Schema 3, noch ohne Arbeitsblätter) lässt sich sichern, ohne sie zu migrieren', async () => {
  const dir = fs.mkdtempSync(path.join(scratch, 'old-'));
  const db = openDatabase(path.join(dir, 'old.db'));
  db.exec('CREATE TABLE "user" (id TEXT PRIMARY KEY)');
  migrate(db, MIGRATIONS.slice(0, 3));
  db.exec(`INSERT INTO "user" (id) VALUES ('u1')`);
  const { dir: target, manifest } = await createBackup({ db, uploadsDir: path.join(dir, 'uploads'), targetDir: path.join(dir, 'backups') });
  assert.deepEqual([manifest.schemaVersion, manifest.users, manifest.sheets, manifest.files], [3, 1, 0, 0]);
  assert.equal(Number(db.prepare('PRAGMA user_version').get()?.user_version), 3, 'nicht migriert');
  assert.ok(fs.existsSync(path.join(target, 'manifest.json')));
  db.close();
});

test('restoreBackup: ersetzt Datenbank und Ablage, legt die bisherigen beiseite; ältere Schemas gehen, neuere nicht', async () => {
  const setup = smallSetup('direkt');
  const { dir } = await createBackup({ db: setup.db, uploadsDir: setup.uploadsDir, targetDir: setup.backups });
  const saved = dump(setup.dbFile);
  // Ändern: Person b weg, neue Datei
  setup.db.exec(`DELETE FROM "user" WHERE id = 'person-b'`);
  fs.writeFileSync(path.join(setup.uploadsDir, 'person-a', 'blatt-2'), 'neu');
  setup.db.close();
  const changed = dump(setup.dbFile);
  const now = new Date('2026-11-01T08:00:00.000Z');
  // Bisheriges zusammen in einem Ordner neben der Datenbank, mit den ursprünglichen Namen
  const keptDir = path.join(path.dirname(setup.dbFile), 'before-restore-2026-11-01T08-00-00-000Z');

  const { kept, manifest } = restoreBackup({ backupDir: dir, dbFile: setup.dbFile, uploadsDir: setup.uploadsDir, maxSchemaVersion: SCHEMA, now });
  assert.equal(manifest.users, 2);
  assert.deepEqual(kept, [path.join(keptDir, 'studymate.db'), path.join(keptDir, 'uploads')]);
  assert.equal(modeOf(keptDir), '700');
  assert.deepEqual(dump(setup.dbFile), saved);
  assert.deepEqual(dump(path.join(keptDir, 'studymate.db')), changed, 'bisherige Datenbank beiseitegelegt');
  assert.deepEqual(fs.readdirSync(path.join(setup.uploadsDir, 'person-a')), ['blatt-1']);
  assert.deepEqual(fs.readdirSync(path.join(keptDir, 'uploads', 'person-a')).sort(), ['blatt-1', 'blatt-2']);
  assert.equal(modeOf(setup.dbFile), '600');
  assert.deepEqual(tree(setup.uploadsDir), ['person-a 700', 'person-a/blatt-1 600']);

  // Sicherung mit älterem Schema: geht (StudyMate migriert beim Start)
  const old = path.join(scratch, 'alt');
  const oldDb = openDatabase(path.join(old, 'live.db'));
  oldDb.exec('CREATE TABLE "user" (id TEXT PRIMARY KEY); CREATE TABLE session (id TEXT PRIMARY KEY, "userId" TEXT)');
  migrate(oldDb, MIGRATIONS.slice(0, SCHEMA - 1));
  const oldBackup = await createBackup({ db: oldDb, uploadsDir: path.join(old, 'keine-ablage'), targetDir: path.join(old, 'backups') });
  oldDb.close();
  assert.equal(oldBackup.manifest.schemaVersion, SCHEMA - 1);
  const target = path.join(old, 'ziel', 'studymate.db');
  restoreBackup({ backupDir: oldBackup.dir, dbFile: target, uploadsDir: path.join(old, 'ziel', 'uploads'), maxSchemaVersion: SCHEMA });
  const restored = openDatabase(target);
  assert.deepEqual(migrate(restored, MIGRATIONS), [SCHEMA]);
  restored.close();

  // Neuer als der Code: abgelehnt, bevor etwas beiseitegelegt wird
  assert.throws(() => restoreBackup({ backupDir: dir, dbFile: setup.dbFile, uploadsDir: setup.uploadsDir, maxSchemaVersion: SCHEMA - 1 }),
    { message: `Die Sicherung ist neuer (Schema ${SCHEMA}) als dieser Code (Schema ${SCHEMA - 1}).` });
  assert.deepEqual(fs.readdirSync(path.dirname(setup.dbFile)).filter((name) => name.startsWith('before-restore-')), [path.basename(keptDir)],
    'nichts Neues beiseitegelegt');
});

// ---------- Befehle im Terminal ----------

/**
 * Startet StudyMate auf einer eigenen Datenbank (ohne KI, Mailer sammelt Links).
 * @param {string} dbFile
 */
async function startOn(dbFile) {
  const config = readConfig({
    STUDYMATE_PORT: '0', STUDYMATE_DB: dbFile, BETTER_AUTH_SECRET: TEST_SECRET,
    STUDYMATE_CATALOG: path.join(import.meta.dirname, 'fixtures', 'catalog.json'),
  });
  /** @type {Array<{ email: string, url: string }>} */
  const sent = [];
  const app = await startServer(config, { ai: null, mailer: { delivery: 'terminal', sendSignInLink: async (message) => void sent.push(message), sendPasswordResetLink: async () => {} } });
  const address = app.server.address();
  const port = typeof address === 'object' && address ? address.port : 0;
  return {
    port, origin: app.origin, sent, app, dir: path.dirname(dbFile),
    /** Beenden und warten, bis die Datenbank zu ist (WAL zurückgeschrieben) */
    stop: async () => {
      app.server.closeAllConnections();
      await new Promise((resolve) => app.server.close(() => resolve(undefined)));
      await until(() => !app.db.isOpen, 5_000);
    },
  };
}

test('Rundweg: Sichern während StudyMate läuft → Konto löschen → Wiederherstellen; Daten, Datei und alte Session sind wieder da', async () => {
  const dir = path.join(scratch, 'rundweg');
  const dbFile = path.join(dir, 'live', 'studymate.db');
  const uploadsDir = path.join(dir, 'live', 'uploads');
  const backups = path.join(dir, 'backups');
  /** @type {Awaited<ReturnType<typeof startOn>>} */
  let server = await startOn(dbFile);
  const client = authClient(() => /** @type {any} */ (server));
  saveModule(server.app.db, MODULE_901, { sourceFile: 'module-901.js', sourceSha256: 'test' });
  saveQuestions(server.app.db, { source: 'dev', reviewed: true, keyPrefix: 'dev:901-2', data: QUESTIONS_901 });

  // Konto mit Modul, Prüfungsdatum, Antwort und einem Blatt (ohne KI bleibt die Datei liegen)
  const email = 'rita.rundweg@stu.gbchur.ch';
  assert.equal((await client.requestLink(email)).status, 200);
  const cookie = cookiesFrom((await client.verify(client.lastToken())).headers);
  const headers = client.sameOrigin(cookie);
  assert.equal((await request(server.port, 'POST', '/api/my-modules/901', { headers, body: '{}' })).status, 200);
  assert.equal((await request(server.port, 'PUT', '/api/my-modules/901/exam-date', { headers, body: '{"examDate":"2027-01-15"}' })).status, 200);
  const round = (await request(server.port, 'POST', '/api/practice/rounds', { headers, body: '{"module":"901"}' })).json.round;
  assert.equal((await request(server.port, 'POST', `/api/practice/rounds/${round.id}/answers`, {
    headers, body: JSON.stringify({ position: 0, choice: 1, clientId: randomUUID() }),
  })).status, 200);
  const sheetText = `Blatt für den Rundweg ${randomUUID()}`;
  const uploaded = await request(server.port, 'POST', '/api/sheets?module=901', {
    headers: { Origin: server.origin, Cookie: cookie, 'Content-Type': 'application/octet-stream', 'X-Sheet-Name': 'Rundweg.txt' }, body: sheetText,
  });
  assert.equal(uploaded.status, 201, uploaded.text);
  const sheetId = uploaded.json.sheet.id;

  // Sichern, während der Server läuft (die letzten Änderungen stehen noch im WAL)
  assert.ok(fs.existsSync(`${dbFile}-wal`) && fs.statSync(`${dbFile}-wal`).size > 0, 'Änderungen im WAL');
  const env = { STUDYMATE_DB: dbFile, STUDYMATE_PORT: String(server.port) };
  const backup = await runTool('backup.js', [backups], env);
  assert.equal(backup.code, 0, backup.stderr);
  assert.equal(backup.stderr, '');
  const [backupDir] = fs.readdirSync(backups).map((name) => path.join(backups, name));
  assert.equal(backup.stdout, `✓ Sicherung in ${backupDir}: 1 Personen, 1 Arbeitsblätter, 1 Dateien (Schema ${SCHEMA}).\n`);
  assert.match(path.basename(backupDir), /^studymate-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z$/);
  const userId = String(server.app.db.prepare('SELECT id FROM "user"').get()?.id);
  assert.deepEqual(tree(backupDir), ['manifest.json 600', 'studymate.db 600', 'uploads 700', `uploads/${userId} 700`, `uploads/${userId}/${sheetId} 600`]);
  assert.equal(modeOf(backups), '700');
  const atBackup = dump(path.join(backupDir, 'studymate.db'));
  assert.equal(atBackup.tables.sheet.length, 1, 'Blatt aus dem WAL in der Sicherung');
  assert.equal(atBackup.tables.answer.length, 1);
  assert.equal(atBackup.tables.session.length, 1);

  // Ändern: Konto löschen (Zeilen und Datei weg), dazu ein Gast
  assert.equal((await request(server.port, 'POST', '/api/account/delete', { headers, body: '{"confirm":true}' })).status, 200);
  assert.equal((await request(server.port, 'POST', '/api/auth/sign-in/anonymous', { headers: client.sameOrigin(), body: '{}' })).status, 200);
  assert.equal(fs.existsSync(path.join(uploadsDir, userId)), false);

  // Wiederherstellen, solange StudyMate läuft: abgelehnt, nichts angefasst
  const liveFiles = fs.readdirSync(path.dirname(dbFile)).sort();
  const running = await runTool('restore.js', [backupDir, '--yes'], env);
  assert.deepEqual(running, { code: 1, stdout: '', stderr: `✗ Auf Port ${server.port} läuft noch etwas (StudyMate?). Erst beenden, dann wiederherstellen.\n` });
  assert.deepEqual(fs.readdirSync(path.dirname(dbFile)).sort(), liveFiles);

  const port = server.port;
  await server.stop();
  const changed = dump(dbFile);
  assert.equal(changed.tables.user.length, 1, 'nur der Gast');
  const liveBefore = fingerprint(path.dirname(dbFile));

  // Ohne --yes: nur der Hinweis, nichts angefasst
  for (const args of [[backupDir], ['--yes'], []]) {
    const refused = await runTool('restore.js', args, env);
    assert.equal(refused.code, 2, JSON.stringify(args));
    assert.equal(refused.stdout, '');
    assert.equal(refused.stderr, 'Aufruf: npm run restore -- <sicherungsordner> --yes\n'
      + 'Ersetzt die Datenbank und die Arbeitsblätter durch die Sicherung (die bisherigen bleiben daneben liegen).\n');
  }
  assert.deepEqual(fingerprint(path.dirname(dbFile)), liveBefore);

  const restored = await runTool('restore.js', [backupDir, '--yes'], env);
  assert.equal(restored.code, 0, restored.stderr);
  assert.equal(restored.stderr, '');
  const manifest = JSON.parse(fs.readFileSync(path.join(backupDir, 'manifest.json'), 'utf8'));
  const lines = restored.stdout.trimEnd().split('\n');
  assert.equal(lines[0], `✓ Wiederhergestellt: Sicherung vom ${manifest.createdAt} (1 Personen, 1 Arbeitsblätter).`);
  const keptFiles = lines.slice(1).map((line) => /^ {2}Bisherige Daten beiseitegelegt: (.+)$/.exec(line)?.[1]);
  const stamp = /\/before-restore-(\d{4}-\d{2}-\d{2}T[\d-]+Z)\/studymate\.db$/.exec(String(keptFiles[0]))?.[1];
  assert.ok(stamp, restored.stdout);
  const keptDir = path.join(path.dirname(dbFile), `before-restore-${stamp}`);
  assert.deepEqual(keptFiles, [path.join(keptDir, 'studymate.db'), path.join(keptDir, 'uploads')]);
  assert.equal(modeOf(keptDir), '700');
  assert.ok(fs.statSync(path.join(keptDir, 'uploads')).isDirectory(), 'bisherige Ablage beiseitegelegt');

  // Wiederhergestellt: genau der Stand der Sicherung; das Bisherige liegt daneben
  assert.deepEqual(dump(dbFile), atBackup);
  assert.deepEqual(dump(String(keptFiles[0])), changed, 'bisherige Datenbank unverändert beiseitegelegt');
  assert.equal(fs.readFileSync(path.join(uploadsDir, userId, sheetId), 'utf8'), sheetText);
  assert.equal(modeOf(dbFile), '600');
  assert.deepEqual(tree(uploadsDir), [`${userId} 700`, `${userId}/${sheetId} 600`]);

  // StudyMate auf den wiederhergestellten Daten: alte Session gilt, Modul, Datum und Blatt sind da
  server = await startOn(dbFile);
  try {
    assert.notEqual(server.port, 0);
    assert.deepEqual((await client.session(cookie)).user, { isGuest: false, email });
    const modules = await request(server.port, 'GET', '/api/my-modules', { headers: { Cookie: cookie } });
    assert.deepEqual(modules.json.modules.map((/** @type {any} */ m) => [m.number ?? m.module, m.examDate]), [['901', '2027-01-15']]);
    const file = await request(server.port, 'GET', `/api/sheets/${sheetId}/file`, { headers: { Cookie: cookie } });
    assert.equal(file.status, 200);
    assert.equal(file.text, sheetText);
  } finally {
    await server.stop();
  }
  assert.notEqual(port, 0);
});

test('npm run restore: belegter Port, neueres Schema, beschädigte Datei, fehlendes oder kaputtes Manifest, kein Sicherungsordner → Exit 1 mit Meldung, nichts angefasst', async () => {
  const setup = smallSetup('riegel');
  const { dir } = await createBackup({ db: setup.db, uploadsDir: setup.uploadsDir, targetDir: setup.backups });
  setup.db.close();
  const port = await freePort();
  const env = { STUDYMATE_DB: setup.dbFile, STUDYMATE_PORT: String(port) };
  const live = path.dirname(setup.dbFile);
  const before = fingerprint(live);

  /**
   * Kopie der Sicherung, verändert durch change.
   * @param {string} name
   * @param {(copy: string) => void} change
   */
  const variant = (name, change) => {
    const copy = path.join(setup.dir, name);
    fs.cpSync(dir, copy, { recursive: true });
    change(copy);
    return copy;
  };
  const newer = variant('neuer', (copy) => {
    const db = new DatabaseSync(path.join(copy, 'studymate.db'));
    db.exec(`PRAGMA user_version = ${SCHEMA + 1}`);
    db.close();
  });
  const garbage = variant('kein-sqlite', (copy) => fs.writeFileSync(path.join(copy, 'studymate.db'), Buffer.alloc(8192, 7)));
  // Seiten des Index von "user" überschreiben: Die Datei öffnet sich, quick_check findet den Schaden
  const damaged = variant('beschaedigt', (copy) => {
    const file = path.join(copy, 'studymate.db');
    const db = new DatabaseSync(file);
    const root = Number(db.prepare("SELECT rootpage FROM sqlite_master WHERE name = 'sqlite_autoindex_user_1'").get()?.rootpage);
    db.close();
    const bytes = fs.readFileSync(file);
    const pageSize = bytes.readUInt16BE(16);
    bytes.fill(0x41, (root - 1) * pageSize + 8, root * pageSize);
    fs.writeFileSync(file, bytes);
  });
  const noManifest = variant('ohne-manifest', (copy) => fs.rmSync(path.join(copy, 'manifest.json')));
  const badManifest = variant('kaputtes-manifest', (copy) => fs.writeFileSync(path.join(copy, 'manifest.json'), '{ nicht json'));
  const notABackup = path.join(setup.dir, 'irgendein-ordner');
  fs.mkdirSync(notABackup);

  /** @type {Array<[string, string, RegExp]>} */
  const cases = [
    ['neueres Schema', newer, new RegExp(`^✗ Wiederherstellung gescheitert: Die Sicherung ist neuer \\(Schema ${SCHEMA + 1}\\) als dieser Code \\(Schema ${SCHEMA}\\)\\.\\n$`)],
    ['keine SQLite-Datei', garbage, /^✗ Wiederherstellung gescheitert: .*(not a database|beschädigt).*\n$/],
    ['beschädigte Seiten', damaged, /^✗ Wiederherstellung gescheitert: (Die gesicherte Datenbank ist beschädigt\.|database disk image is malformed)\n$/],
    ['ohne manifest.json', noManifest, /^✗ Wiederherstellung gescheitert: .+ ist keine Sicherung von StudyMate \(manifest\.json oder studymate\.db fehlt\)\.\n$/],
    ['kaputtes manifest.json', badManifest, /^✗ Wiederherstellung gescheitert: .+\n$/],
    ['fremder Ordner', notABackup, /ist keine Sicherung von StudyMate/],
    ['fehlender Ordner', path.join(setup.dir, 'gibt-es-nicht'), /ist keine Sicherung von StudyMate/],
  ];
  for (const [label, source, message] of cases) {
    const res = await runTool('restore.js', [source, '--yes'], env);
    assert.equal(res.code, 1, `${label}: ${res.stdout}${res.stderr}`);
    assert.equal(res.stdout, '', label);
    assert.match(res.stderr, message, label);
    assert.deepEqual(fingerprint(live), before, `${label}: nichts angefasst`);
  }

  // Belegter Port: abgelehnt, auch mit gültiger Sicherung
  const occupied = await occupyPort(port);
  try {
    const res = await runTool('restore.js', [dir, '--yes'], env);
    assert.deepEqual(res, { code: 1, stdout: '', stderr: `✗ Auf Port ${port} läuft noch etwas (StudyMate?). Erst beenden, dann wiederherstellen.\n` });
  } finally {
    await occupied.close();
  }
  assert.deepEqual(fingerprint(live), before);

  // Zum Schluss die gültige Sicherung: geht
  const ok = await runTool('restore.js', [dir, '--yes'], env);
  assert.equal(ok.code, 0, ok.stderr);
  assert.match(ok.stdout, /^✓ Wiederhergestellt: Sicherung vom .+ \(2 Personen, 0 Arbeitsblätter\)\.\n/);
});

test('npm run backup: ohne Zielordner Exit 2 mit Hinweis', async () => {
  const setup = smallSetup('backup-aufruf');
  setup.db.close();
  const res = await runTool('backup.js', [], { STUDYMATE_DB: setup.dbFile });
  assert.deepEqual(res, { code: 2, stdout: '', stderr: 'Aufruf: npm run backup -- <zielordner>\n' });
  assert.equal(fs.existsSync(setup.backups), false);
});

test('npm run backup ohne Datenbank (z. B. vertippter Pfad): Abbruch mit Meldung, keine neue Datenbank, kein halber Sicherungsordner', async () => {
  const dir = path.join(scratch, 'ohne-datenbank');
  const missing = path.join(dir, 'vertippt', 'studymate.db');
  const backups = path.join(dir, 'backups');
  const res = await runTool('backup.js', [backups], { STUDYMATE_DB: missing });
  assert.deepEqual(res, { code: 1, stdout: '', stderr: `✗ Keine Datenbank unter ${missing}. Pfad prüfen (STUDYMATE_DB).\n` });
  assert.equal(fs.existsSync(path.dirname(missing)), false, 'auch kein Ordner');
  assert.equal(fs.existsSync(missing), false, 'Sicherung legt eine leere Datenbank an');
  const leftovers = fs.existsSync(backups) ? fs.readdirSync(backups, { recursive: true, encoding: 'utf8' }) : [];
  assert.deepEqual(leftovers, [], 'halbe Sicherung (studymate.db ohne manifest.json) bleibt liegen');
});

test('npm run restore: leere, fremde oder unvollständige Datenbank in der Sicherung wird abgelehnt, die bisherigen Daten bleiben in Gebrauch', async () => {
  const setup = smallSetup('leer');
  const { dir } = await createBackup({ db: setup.db, uploadsDir: setup.uploadsDir, targetDir: setup.backups });
  setup.db.close();
  const env = { STUDYMATE_DB: setup.dbFile, STUDYMATE_PORT: String(await freePort()) };
  const live = path.dirname(setup.dbFile);
  const before = fingerprint(live);
  const refusal = '✗ Wiederherstellung gescheitert: Die Sicherung enthält keine Datenbank von StudyMate.\n';
  /**
   * Kopie der gültigen Sicherung, deren Datenbank change verändert.
   * @param {string} name
   * @param {(file: string) => void} change
   */
  const variant = (name, change) => {
    const copy = path.join(setup.dir, name);
    fs.cpSync(dir, copy, { recursive: true });
    change(path.join(copy, 'studymate.db'));
    return copy;
  };
  /** @param {string} file @param {string} sql */
  const exec = (file, sql) => {
    const db = new DatabaseSync(file);
    db.exec(sql);
    db.close();
  };
  const cases = [
    // Abgebrochene Kopie: 0 Bytes (SQLite öffnet das als leere Datenbank, quick_check «ok»)
    ['leere Datei', variant('null-bytes', (file) => fs.writeFileSync(file, ''))],
    ['fremde SQLite-Datei', variant('fremd', (file) => {
      fs.rmSync(file);
      exec(file, 'CREATE TABLE notizen (text TEXT)');
    })],
    ['Schema 0 mit allen Tabellen', variant('schema-0', (file) => exec(file, 'PRAGMA user_version = 0'))],
    ...['user', 'session', 'module_version', 'question', 'answer'].map((table) => [`ohne Tabelle ${table}`, variant(`ohne-${table}`, (file) => {
      exec(file, `PRAGMA foreign_keys = OFF; DROP TABLE "${table}"`);
    })]),
  ];
  for (const [label, source] of cases) {
    const res = await runTool('restore.js', [source, '--yes'], env);
    assert.deepEqual(res, { code: 1, stdout: '', stderr: refusal }, label);
    assert.deepEqual(fingerprint(live), before, `${label}: nichts angefasst`);
  }
  // Die unveränderte Sicherung geht
  assert.equal((await runTool('restore.js', [dir, '--yes'], env)).code, 0);
});

test('Wiederherstellen nach einem Absturz (WAL nicht zurückgeschrieben): die beiseitegelegte Datenbank enthält den letzten Stand', async () => {
  const setup = smallSetup('absturz');
  const { dir } = await createBackup({ db: setup.db, uploadsDir: setup.uploadsDir, targetDir: setup.backups });
  setup.db.exec(`INSERT INTO "user" (id) VALUES ('nach-der-sicherung')`);
  // Abbild nach einem Absturz: Dateien kopieren, solange die Verbindung offen ist (Änderungen im WAL)
  const crashed = path.join(setup.dir, 'abgestuerzt', 'studymate.db');
  fs.mkdirSync(path.dirname(crashed));
  for (const suffix of ['', '-wal', '-shm']) fs.copyFileSync(`${setup.dbFile}${suffix}`, `${crashed}${suffix}`);
  setup.db.close();
  assert.ok(fs.statSync(`${crashed}-wal`).size > 0, 'Änderungen stehen im WAL');

  const res = await runTool('restore.js', [dir, '--yes'], { STUDYMATE_DB: crashed, STUDYMATE_PORT: String(await freePort()) });
  assert.equal(res.code, 0, res.stderr);
  const keptDb = /Bisherige Daten beiseitegelegt: (.+\/before-restore-[^/\n]+\/studymate\.db)\n/.exec(res.stdout)?.[1];
  assert.ok(keptDb, res.stdout);
  // Datenbank, -wal und -shm liegen zusammen und mit den ursprünglichen Namen
  assert.deepEqual(fs.readdirSync(path.dirname(String(keptDb))).sort(), ['studymate.db', 'studymate.db-shm', 'studymate.db-wal']);
  // Wer die beiseitegelegte Datenbank öffnet (z. B. um etwas zurückzuholen), muss den letzten Stand sehen
  const files = fs.readdirSync(path.dirname(crashed)).sort().join(', ');
  const kept = new DatabaseSync(keptDb);
  try {
    const tables = kept.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((row) => String(row.name));
    assert.ok(tables.includes('user'), `beiseitegelegte Datenbank ohne Tabellen; das WAL liegt unter anderem Namen daneben: ${files}`);
    assert.deepEqual(kept.prepare('SELECT id FROM "user" ORDER BY id').all().map((row) => row.id), ['nach-der-sicherung', 'person-a', 'person-b']);
  } finally {
    kept.close();
  }
});

test('Sicherung nie ins Projekt: Ziele im Repository (auch über einen Symlink) werden abgelehnt, bevor etwas entsteht; npm run backup meldet es', async () => {
  const setup = smallSetup('ins-projekt');
  const repo = path.resolve(import.meta.dirname, '..', '..');
  const tag = randomUUID().slice(0, 8);
  const targets = [
    path.join(repo, `studymate-sicherung-${tag}`),
    path.join(repo, 'app', 'test-results', `sicherung-${tag}`),
    path.join(repo, 'app', 'public', `sicherung-${tag}`),
  ];
  const link = path.join(setup.dir, 'link-ins-projekt');
  fs.symlinkSync(path.join(repo, 'app', 'test-results'), link);
  const viaLink = path.join(link, `sicherung-${tag}`);
  const message = new RegExp(`^Sicherungen gehören nicht ins Projekt \\(${repo.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')}\\); im Projekt nur unter local/ oder app/var/\\.$`);
  try {
    for (const targetDir of [...targets, viaLink]) {
      await assert.rejects(createBackup({ db: setup.db, uploadsDir: setup.uploadsDir, targetDir }), { message }, targetDir);
      assert.equal(fs.existsSync(targetDir), false, `${targetDir} angelegt`);
    }
    const res = await runTool('backup.js', [targets[1]], { STUDYMATE_DB: setup.dbFile });
    assert.equal(res.code, 1);
    assert.equal(res.stdout, '');
    assert.match(res.stderr, /^✗ Sicherung gescheitert: Sicherungen gehören nicht ins Projekt /);
    assert.equal(fs.existsSync(targets[1]), false);
  } finally {
    setup.db.close();
    // Falls der Riegel versagt hätte: nur genau diese Ordner wegräumen
    for (const targetDir of targets) fs.rmSync(targetDir, { recursive: true, force: true });
  }
});

test('npm run backup migriert nicht: Eine Datenbank mit älterem Schema wird so gesichert, wie sie ist', async () => {
  const dir = path.join(scratch, 'ohne-migration');
  const dbFile = path.join(dir, 'live', 'studymate.db');
  const db = openDatabase(dbFile);
  db.exec('CREATE TABLE "user" (id TEXT PRIMARY KEY); CREATE TABLE session (id TEXT PRIMARY KEY, "userId" TEXT)');
  migrate(db, MIGRATIONS.slice(0, SCHEMA - 1));
  db.close();
  const res = await runTool('backup.js', [path.join(dir, 'backups')], { STUDYMATE_DB: dbFile });
  assert.equal(res.code, 0, res.stderr);
  assert.match(res.stdout, new RegExp(`\\(Schema ${SCHEMA - 1}\\)\\.\\n$`));
  assert.equal(dump(dbFile).version, SCHEMA - 1, 'Live-Datenbank unverändert');
  const [backupDir] = fs.readdirSync(path.join(dir, 'backups'));
  assert.equal(dump(path.join(dir, 'backups', backupDir, 'studymate.db')).version, SCHEMA - 1);
});
