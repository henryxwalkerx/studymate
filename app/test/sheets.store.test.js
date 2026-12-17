// Arbeitsblätter, Ablage und Datenbank ohne HTTP: Empfang (receiveSheet) mit Platzgrenze vor und
// nach dem Empfang, Grössen- und Inhaltsfehler, Duplikate, Rechte der Dateien, Liste über alle
// Modulfassungen, Löschen (zuerst die Datei), Aufräumen verwaister Dateien beim Start,
// Migration 5 (Tabelle sheet mit ihren Regeln), Gast-Übernahme und Ablageort aus der Konfiguration.
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { startServer } from '../server.js';
import { readConfig } from '../server/config.js';
import { migrate, openDatabase } from '../server/db.js';
import { GUEST_DATA_MERGES, moveGuestData } from '../server/guests.js';
import { MIGRATIONS } from '../server/migrations.js';
import {
  MAX_BYTES_PER_USER, SHEET_ID, SheetError, deleteSheet, getSheet, listSheets, receiveSheet, sweepOrphanFiles, usedBytes,
} from '../server/sheets/store.js';
import { MAX_SHEET_BYTES } from '../shared/sheets.js';
import { docxBytes, exeBytes, jpegBytes, pdfBytes } from './helpers/sheet-files.js';
import { TEST_SECRET } from './helpers/test-server.js';

/** @typedef {import('node:sqlite').DatabaseSync} DatabaseSync */

const MODULE = { number: '901', version: 2 };
const OTHER_MODULE = { number: '903', version: 1 };

/** @type {string} */
let uploadsDir;
/** @type {string} */
let dbDir;
/** @type {DatabaseSync} */
let db;

before(() => {
  dbDir = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'studymate-sheets-'));
  uploadsDir = path.join(dbDir, 'uploads');
  db = openDatabase(path.join(dbDir, 'test.db'));
  // Tabelle von Better Auth, auf die die Migrationen verweisen (hier nur das Nötigste)
  db.exec('CREATE TABLE "user" (id TEXT PRIMARY KEY)');
  migrate(db, MIGRATIONS);
  db.exec(`INSERT INTO "user" (id) VALUES ('user-a'), ('user-b'), ('user-c'), ('user-d'), ('user-e')`);
});

after(() => {
  db.close();
  fs.rmSync(dbDir, { recursive: true, force: true });
});

/**
 * Body wie eine Anfrage: Stücke nacheinander
 * @param {Buffer[]} chunks
 */
async function* bodyOf(...chunks) {
  for (const chunk of chunks) yield chunk;
}

/**
 * @param {string} userId
 * @param {Buffer} content
 * @param {Partial<Parameters<typeof receiveSheet>[2]>} [options]
 * @param {AsyncIterable<Buffer>} [body]
 */
function receive(userId, content, options = {}, body = bodyOf(content)) {
  return receiveSheet(db, body, {
    uploadsDir, userId, ...MODULE, name: 'Blatt.pdf', kind: 'pdf', declaredSize: content.length, ...options,
  });
}

/** Dateien im Ordner einer Person (fehlt der Ordner: keine) @param {string} userId */
const filesOf = (userId) => (fs.existsSync(path.join(uploadsDir, userId)) ? fs.readdirSync(path.join(uploadsDir, userId)).sort() : []);

/** @param {string} userId */
const rowsOf = (userId) => db.prepare('SELECT * FROM sheet WHERE user_id = ? ORDER BY rowid').all(userId);

/**
 * Erwartet einen SheetError mit Status und Code.
 * @param {Promise<unknown>} promise
 * @param {number} status
 * @param {string} code
 */
async function rejectsWith(promise, status, code) {
  await assert.rejects(promise, (error) => {
    assert.ok(error instanceof SheetError, String(error));
    assert.equal(error.status, status);
    assert.equal(error.code, code);
    return true;
  });
}

/**
 * Belegt Platz mit erfundenen Einträgen (je höchstens 20 MiB), ohne Dateien.
 * @param {string} userId
 * @param {number} bytes
 * @returns {string[]} IDs der Einträge
 */
function fill(userId, bytes) {
  const insert = db.prepare(`INSERT INTO sheet (id, user_id, module_number, module_version, file_name, kind, size, sha256, status, created_at)
    VALUES (?, ?, ?, ?, 'Füller.pdf', 'pdf', ?, ?, 'received', ?)`);
  /** @type {string[]} */
  const ids = [];
  for (let rest = bytes; rest > 0; rest -= MAX_SHEET_BYTES) {
    const id = randomBytes(16).toString('base64url');
    insert.run(id, userId, OTHER_MODULE.number, OTHER_MODULE.version, Math.min(rest, MAX_SHEET_BYTES), randomBytes(32).toString('hex'), new Date().toISOString());
    ids.push(id);
  }
  return ids;
}

test('Empfang: Datei liegt unter <uploads>/<Person>/<zufällige ID>, Ordner 0700, Datei 0600, Eintrag «received»', async () => {
  const content = pdfBytes('Empfang');
  const now = new Date('2026-10-30T08:00:00.000Z');
  const sheet = await receive('user-a', content, { name: 'Blatt 1.pdf', now });
  assert.match(sheet.id, SHEET_ID);
  assert.deepEqual(sheet, {
    id: sheet.id, name: 'Blatt 1.pdf', kind: 'pdf', size: content.length, status: 'received', version: 2, createdAt: now.toISOString(),
    error: null, matchedObjectives: null, questionCount: null, originalDeleted: false, job: null,
  });

  const file = path.join(uploadsDir, 'user-a', sheet.id);
  assert.deepEqual(fs.readFileSync(file), content);
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  assert.equal(fs.statSync(path.dirname(file)).mode & 0o777, 0o700);
  assert.equal(fs.statSync(uploadsDir).mode & 0o077, 0, 'auch der Ablageordner ist für andere zu');

  const [row] = rowsOf('user-a');
  assert.equal(row.module_number, '901');
  assert.equal(row.module_version, 2);
  assert.equal(row.file_name, 'Blatt 1.pdf');
  assert.equal(row.sha256, createHash('sha256').update(content).digest('hex'));
  assert.equal(row.status, 'received');
  assert.equal(row.error, null);

  // In Stücken angeliefert ergibt dieselbe Datei und denselben Hash
  const docx = docxBytes('Stückweise');
  const pieces = await receive('user-a', docx, { name: 'a.docx', kind: 'docx' }, bodyOf(docx.subarray(0, 7), docx.subarray(7, 100), docx.subarray(100)));
  assert.deepEqual(fs.readFileSync(path.join(uploadsDir, 'user-a', pieces.id)), docx);
  assert.equal(rowsOf('user-a')[1].sha256, createHash('sha256').update(docx).digest('hex'));
});

test('Empfang: mehr als angekündigt → 413, weniger → 400 incomplete; Datei und Eintrag fallen weg', async () => {
  const before = filesOf('user-b');
  const content = pdfBytes('Grösse');
  await rejectsWith(receive('user-b', content, { declaredSize: content.length - 1 }), 413, 'too_large');
  await rejectsWith(receive('user-b', content, { declaredSize: content.length + 1 }), 400, 'incomplete');
  // Nie mehr als 20 MiB, auch wenn mehr angekündigt wäre (die API lässt das nicht zu)
  const big = Buffer.alloc(MAX_SHEET_BYTES + 1, 0x20);
  big.write('%PDF-1.4', 0, 'latin1');
  await rejectsWith(receive('user-b', big, { declaredSize: MAX_SHEET_BYTES + 100 }), 413, 'too_large');
  assert.deepEqual(filesOf('user-b'), before);
  assert.deepEqual(rowsOf('user-b'), []);
});

test('Empfang: Inhalt passt nicht zur Endung → 415 content_mismatch, nichts bleibt liegen', async () => {
  const cases = /** @type {Array<[Buffer, import('../shared/sheets.js').SheetKind]>} */ ([
    [exeBytes(), 'pdf'],
    [pdfBytes(), 'docx'],
    [jpegBytes(), 'text'],
    [Buffer.from('nur Text'), 'image'],
    [docxBytes(), 'pdf'],
  ]);
  for (const [content, kind] of cases) {
    await rejectsWith(receive('user-b', content, { kind }), 415, 'content_mismatch');
  }
  assert.deepEqual(filesOf('user-b'), []);
  assert.deepEqual(rowsOf('user-b'), []);
});

test('Empfang: Abbruch mitten im Body (Verbindung weg) → Fehler geht weiter, Datei fällt weg', async () => {
  async function* broken() {
    yield Buffer.from('%PDF-1.4 erster Teil');
    throw Object.assign(new Error('aborted'), { code: 'ECONNRESET' });
  }
  await assert.rejects(receive('user-b', Buffer.alloc(100), {}, broken()), /aborted/);
  assert.deepEqual(filesOf('user-b'), []);
  assert.deepEqual(rowsOf('user-b'), []);
});

test('Duplikat: gleicher Inhalt in derselben Modulfassung → 409 mit dem früheren Namen; anderswo erlaubt', async () => {
  const content = pdfBytes('Duplikat');
  const first = await receive('user-c', content, { name: 'Original.pdf' });
  const files = filesOf('user-c');
  const error = await receive('user-c', content, { name: 'Kopie.pdf' }).catch((/** @type {unknown} */ e) => e);
  assert.ok(error instanceof SheetError);
  assert.equal(error.status, 409);
  assert.equal(error.code, 'duplicate');
  assert.deepEqual(error.details, { name: 'Original.pdf' });
  assert.deepEqual(filesOf('user-c'), files, 'die zweite Datei fällt weg');

  // Andere Modulfassung, anderes Modul, andere Person: kein Duplikat
  await receive('user-c', content, { name: 'Neue Fassung.pdf', version: 3 });
  await receive('user-c', content, { name: 'Anderes Modul.pdf', ...OTHER_MODULE });
  await receive('user-d', content, { name: 'Original.pdf' });
  assert.equal(rowsOf('user-c').length, 3);

  // Nach dem Löschen geht derselbe Inhalt wieder
  assert.equal(deleteSheet(db, uploadsDir, 'user-c', first.id), true);
  const again = await receive('user-c', content, { name: 'Wieder da.pdf' });
  assert.equal(again.name, 'Wieder da.pdf');
});

test('Platz: 300 MiB pro Person; voll vor dem Empfang → 409 storage_full, ohne ein Byte zu lesen', async () => {
  assert.equal(MAX_BYTES_PER_USER, 300 * 1024 * 1024);
  const fillers = fill('user-e', MAX_BYTES_PER_USER - 10);
  assert.equal(usedBytes(db, 'user-e'), MAX_BYTES_PER_USER - 10);

  let read = false;
  async function* watched() {
    read = true;
    yield Buffer.from('%PDF-123456');
  }
  await rejectsWith(receive('user-e', Buffer.alloc(11), {}, watched()), 409, 'storage_full');
  assert.equal(read, false, 'der Body wird gar nicht erst gelesen');
  assert.deepEqual(filesOf('user-e'), []);

  // Genau bis zur Grenze geht es noch (10 Byte frei → 10-Byte-Datei), danach nichts mehr
  const fits = await receive('user-e', Buffer.from('%PDF-12345'));
  assert.equal(fits.size, 10);
  assert.equal(usedBytes(db, 'user-e'), MAX_BYTES_PER_USER);
  await rejectsWith(receive('user-e', Buffer.from('y'), { name: 'b.txt', kind: 'text' }), 409, 'storage_full');

  // Aufräumen für die folgenden Tests
  for (const id of [...fillers, fits.id]) db.prepare('DELETE FROM sheet WHERE id = ?').run(id);
  fs.rmSync(path.join(uploadsDir, 'user-e'), { recursive: true, force: true });
});

test('Platz: nach dem Empfang noch einmal prüfen (zwei Uploads gleichzeitig) → 409, Datei fällt weg', async () => {
  /** @type {string[]} */
  let fillers = [];
  async function* meanwhileFull() {
    yield Buffer.from('%PDF-1.4 ');
    // Während dieser Upload läuft, wird ein anderer fertig und füllt den Platz fast ganz
    fillers = fill('user-e', MAX_BYTES_PER_USER - 5);
    yield Buffer.from('zweiter Teil');
  }
  const size = Buffer.byteLength('%PDF-1.4 zweiter Teil');
  await rejectsWith(receive('user-e', Buffer.alloc(size), {}, meanwhileFull()), 409, 'storage_full');
  assert.deepEqual(filesOf('user-e'), []);
  assert.equal(usedBytes(db, 'user-e'), MAX_BYTES_PER_USER - 5, 'kein zusätzlicher Eintrag');
  for (const id of fillers) db.prepare('DELETE FROM sheet WHERE id = ?').run(id);
});

test('Ablage: Benutzer-IDs, die nicht wie eine ID aussehen, werden nie zu einem Pfad', async () => {
  for (const userId of ['../user-a', 'a/b', '', '..', 'x'.repeat(65), 'user a']) {
    await assert.rejects(receive(userId, pdfBytes()), /Benutzer-ID/, JSON.stringify(userId));
  }
  assert.equal(fs.existsSync(path.join(uploadsDir, 'a')), false);
  assert.equal(fs.existsSync(path.join(dbDir, 'user-a')), false);
});

test('Auflisten: alle Fassungen eines Moduls (mit version), nur eigene, neueste zuerst', async () => {
  await receive('user-d', jpegBytes('alt'), { name: 'alt.jpg', kind: 'image', now: new Date('2100-01-01T00:00:00Z') });
  await receive('user-d', Buffer.from('neu'), { name: 'neu.txt', kind: 'text', now: new Date('2100-01-02T00:00:00Z') });
  await receive('user-d', pdfBytes('alte Fassung'), { name: 'Alte Fassung.pdf', version: 1, now: new Date('2099-01-01T00:00:00Z') });
  await receive('user-d', Buffer.from('anderes Modul'), { name: 'x.txt', kind: 'text', ...OTHER_MODULE });
  const listed = listSheets(db, 'user-d', '901');
  // Original.pdf stammt aus dem Duplikat-Test (Zeitpunkt: jetzt)
  assert.deepEqual(listed.map((sheet) => [sheet.name, sheet.version]), [['neu.txt', 2], ['alt.jpg', 2], ['Alte Fassung.pdf', 1], ['Original.pdf', 2]]);
  assert.deepEqual(Object.keys(listed[0]).sort(), [
    'createdAt', 'error', 'id', 'job', 'kind', 'matchedObjectives', 'name', 'originalDeleted', 'questionCount', 'size', 'status', 'version',
  ]);
  assert.deepEqual(listSheets(db, 'user-d', '903').map((sheet) => [sheet.name, sheet.version]), [['x.txt', 1]]);
  assert.deepEqual(listSheets(db, 'user-d', '904'), []);
  assert.deepEqual(listSheets(db, 'user-a', '903'), []);
  assert.ok(!listSheets(db, 'user-a', '901').some((sheet) => sheet.name === 'neu.txt'));
});

test('Holen und Löschen: fremde IDs wie unbekannte; Löschen entfernt zuerst die Datei, dann den Eintrag', async () => {
  const older = await receive('user-d', jpegBytes('löschen alt'), { name: 'weg.jpg', kind: 'image' });
  const newer = await receive('user-d', Buffer.from('löschen neu'), { name: 'weg.txt', kind: 'text' });
  const dir = path.join(uploadsDir, 'user-d');

  // Fremde und unbekannte IDs sehen gleich aus
  assert.equal(getSheet(db, uploadsDir, 'user-a', newer.id), null);
  assert.equal(getSheet(db, uploadsDir, 'user-d', 'A'.repeat(22)), null);
  assert.equal(getSheet(db, uploadsDir, 'user-d', '../../user-a/x'), null);
  assert.equal(getSheet(db, uploadsDir, 'user-d', newer.id)?.file, path.join(dir, newer.id));
  assert.equal(getSheet(db, uploadsDir, 'user-d', newer.id)?.version, 2);

  assert.equal(deleteSheet(db, uploadsDir, 'user-a', older.id), false, 'fremde Person löscht nichts');
  assert.ok(fs.existsSync(path.join(dir, older.id)));
  assert.equal(deleteSheet(db, uploadsDir, 'user-d', older.id), true);
  assert.equal(fs.existsSync(path.join(dir, older.id)), false);
  assert.equal(db.prepare('SELECT 1 FROM sheet WHERE id = ?').get(older.id), undefined);
  assert.equal(deleteSheet(db, uploadsDir, 'user-d', older.id), false, 'zweimal löschen');
  assert.equal(fs.statSync(dir).mode & 0o777, 0o700, 'Ordner bleibt privat');

  // Lässt sich die Datei nicht löschen, bleibt auch der Eintrag (kein Eintrag ohne Datei)
  if (process.getuid?.() !== 0) {
    fs.chmodSync(dir, 0o500);
    try {
      assert.throws(() => deleteSheet(db, uploadsDir, 'user-d', newer.id), /EACCES|EPERM/);
    } finally {
      fs.chmodSync(dir, 0o700);
    }
    assert.ok(fs.existsSync(path.join(dir, newer.id)), 'Datei noch da');
    assert.ok(db.prepare('SELECT 1 FROM sheet WHERE id = ?').get(newer.id), 'Eintrag noch da');
  }

  // Fehlt die Datei schon, verschwindet der Eintrag trotzdem
  fs.rmSync(path.join(dir, newer.id));
  assert.equal(deleteSheet(db, uploadsDir, 'user-d', newer.id), true);
  assert.equal(db.prepare('SELECT 1 FROM sheet WHERE id = ?').get(newer.id), undefined);
});

test('Aufräumen: Dateien ohne Eintrag und leere Ordner verschwinden; Fremdes, Symlinks und ungültige Ordner bleiben', () => {
  const m = openDatabase(':memory:');
  m.exec('CREATE TABLE "user" (id TEXT PRIMARY KEY)');
  migrate(m, MIGRATIONS);
  m.exec(`INSERT INTO "user" (id) VALUES ('konto-a'), ('konto-b')`);
  const root = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'studymate-sweep-'));
  try {
    const uploads = path.join(root, 'uploads');
    assert.equal(sweepOrphanFiles(m, uploads), 0, 'ohne Ablageordner');

    const keepA = 'K'.repeat(22);
    const keepB = 'B'.repeat(22);
    const insert = m.prepare(`INSERT INTO sheet (id, user_id, module_number, module_version, file_name, kind, size, sha256, status, created_at)
      VALUES (?, ?, '901', 2, 'a.txt', 'text', 1, ?, 'received', 't')`);
    insert.run(keepA, 'konto-a', 'sha-a');
    insert.run(keepB, 'konto-b', 'sha-b');
    /** @param {string} rel @param {string} [content] */
    const put = (rel, content = 'x') => {
      fs.mkdirSync(path.dirname(path.join(uploads, rel)), { recursive: true });
      fs.writeFileSync(path.join(uploads, rel), content);
    };
    put(`konto-a/${keepA}`, 'bleibt');
    put('konto-a/O'.padEnd('konto-a/'.length + 22, 'O'), 'Rest eines Abbruchs');
    put('konto-a/.DS_Store');
    put(`konto-a/${keepB}`, 'gehört konto-b, liegt aber bei konto-a');
    put('konto-a/unterordner/datei');
    put(`konto-b/${keepB}`, 'bleibt');
    put('geloescht/eins');
    put('geloescht/zwei');
    fs.mkdirSync(path.join(uploads, 'leer'));
    put('kein gültiger name/datei', 'bleibt');
    put(`${'x'.repeat(65)}/datei`, 'bleibt');
    put('notiz.txt', 'bleibt');
    // Ausserhalb der Ablage: darf nie verschwinden, auch nicht über Symlinks
    const outside = path.join(root, 'ausserhalb');
    fs.mkdirSync(outside);
    fs.writeFileSync(path.join(outside, 'wichtig'), 'bleibt');
    fs.symlinkSync(outside, path.join(uploads, 'link-konto'));
    fs.symlinkSync(path.join(outside, 'wichtig'), path.join(uploads, 'konto-a', 'verlinkt'));

    assert.equal(sweepOrphanFiles(m, uploads), 7);
    assert.deepEqual(fs.readdirSync(path.join(uploads, 'konto-a')), [keepA]);
    assert.deepEqual(fs.readdirSync(path.join(uploads, 'konto-b')), [keepB]);
    assert.equal(fs.readFileSync(path.join(uploads, 'konto-a', keepA), 'utf8'), 'bleibt');
    assert.equal(fs.existsSync(path.join(uploads, 'geloescht')), false, 'Ordner ohne Einträge ist weg');
    assert.equal(fs.existsSync(path.join(uploads, 'leer')), false, 'leerer Ordner ist weg');
    assert.ok(fs.existsSync(path.join(uploads, 'kein gültiger name', 'datei')));
    assert.ok(fs.existsSync(path.join(uploads, 'x'.repeat(65), 'datei')));
    assert.ok(fs.existsSync(path.join(uploads, 'notiz.txt')));
    assert.ok(fs.lstatSync(path.join(uploads, 'link-konto')).isSymbolicLink(), 'Symlink-Ordner übersprungen');
    assert.equal(fs.readFileSync(path.join(outside, 'wichtig'), 'utf8'), 'bleibt', 'Ziel eines Symlinks bleibt');
    assert.equal(sweepOrphanFiles(m, uploads), 0, 'zweiter Lauf findet nichts mehr');
  } finally {
    m.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('Start: startServer räumt Reste in der Ablage weg, bevor jemand hochlädt', async () => {
  const root = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'studymate-sweep-start-'));
  try {
    const uploads = path.join(root, 'uploads');
    fs.mkdirSync(path.join(uploads, 'abgebrochen'), { recursive: true });
    fs.writeFileSync(path.join(uploads, 'abgebrochen', 'X'.repeat(22)), 'Rest');
    fs.mkdirSync(path.join(uploads, 'kein gültiger name'));
    fs.writeFileSync(path.join(uploads, 'kein gültiger name', 'datei'), 'bleibt');
    const config = readConfig({
      STUDYMATE_PORT: '0',
      STUDYMATE_DB: path.join(root, 'test.db'),
      BETTER_AUTH_SECRET: TEST_SECRET,
      STUDYMATE_CATALOG: path.join(import.meta.dirname, 'fixtures', 'catalog.json'),
    });
    assert.equal(config.uploadsDir, uploads);
    const app = await startServer(config, { mailer: { delivery: 'terminal', sendSignInLink: async () => {}, sendPasswordResetLink: async () => {} } });
    await new Promise((resolve) => app.server.close(resolve));
    assert.equal(fs.existsSync(path.join(uploads, 'abgebrochen')), false);
    assert.ok(fs.existsSync(path.join(uploads, 'kein gültiger name', 'datei')));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

// --- Migration 5 -------------------------------------------------------------------------------

test('Migration 5: Tabelle sheet mit Regeln für Art, Status, Grösse, Modul und Eindeutigkeit', () => {
  const m = openDatabase(':memory:');
  m.exec('CREATE TABLE "user" (id TEXT PRIMARY KEY)');
  migrate(m, MIGRATIONS.slice(0, 4));
  assert.deepEqual(migrate(m, MIGRATIONS.slice(0, 5)), [5]);
  m.exec(`INSERT INTO "user" (id) VALUES ('u'), ('v')`);
  const insert = m.prepare(`INSERT INTO sheet (id, user_id, module_number, module_version, file_name, kind, size, sha256, status, created_at)
    VALUES (?, ?, ?, ?, 'a.pdf', ?, ?, ?, ?, 't')`);
  let n = 0;
  /** @param {Partial<{ user: string, number: string, version: number, kind: string, size: number, sha: string, status: string }>} [o] */
  const row = (o = {}) => insert.run(`id${n++}`, o.user ?? 'u', o.number ?? '901', o.version ?? 2, o.kind ?? 'pdf', o.size ?? 1, o.sha ?? `sha${n}`, o.status ?? 'received');

  for (const kind of ['pdf', 'docx', 'text', 'image']) row({ kind });
  for (const kind of ['exe', 'PDF', 'jpg', '']) assert.throws(() => row({ kind }), /CHECK/, kind);
  for (const status of ['received', 'reading', 'matching', 'writing', 'ready', 'failed']) row({ status });
  for (const status of ['done', 'RECEIVED', '']) assert.throws(() => row({ status }), /CHECK/, status);
  row({ size: 1 });
  row({ size: 20_971_520 });
  for (const size of [0, -1, 20_971_521]) assert.throws(() => row({ size }), /CHECK/, String(size));
  for (const number of ['90', '9010', '']) assert.throws(() => row({ number }), /CHECK/, number);
  assert.throws(() => row({ version: 0 }), /CHECK/);
  assert.throws(() => row({ user: 'niemand' }), /FOREIGN KEY/);
  // STRICT: Text in einer Zahlenspalte wird abgelehnt
  assert.throws(() => m.prepare(`INSERT INTO sheet (id, user_id, module_number, module_version, file_name, kind, size, sha256, status, created_at)
    VALUES ('s', 'u', '901', 2, 'a', 'pdf', 'gross', 'x', 'received', 't')`).run(), /cannot store TEXT value/);

  // Eindeutig pro Person, Modul, Fassung und Inhalt
  row({ sha: 'gleich' });
  assert.throws(() => row({ sha: 'gleich' }), /UNIQUE/);
  row({ sha: 'gleich', version: 3 });
  row({ sha: 'gleich', number: '902' });
  row({ sha: 'gleich', user: 'v' });
  assert.throws(() => insert.run('id0', 'u', '901', 2, 'pdf', 1, 'neu', 'received'), /UNIQUE|PRIMARY KEY/, 'ID doppelt');

  assert.ok(m.prepare("SELECT name FROM sqlite_schema WHERE type = 'index' AND name = 'sheet_user_module'").get());
  // Konto weg → Einträge weg (die Dateien entfernt sweepOrphanFiles beim nächsten Start)
  m.exec(`DELETE FROM "user" WHERE id = 'u'`);
  assert.equal(Number(m.prepare(`SELECT count(*) AS n FROM sheet WHERE user_id = 'u'`).get()?.n), 0);
  assert.equal(Number(m.prepare(`SELECT count(*) AS n FROM sheet WHERE user_id = 'v'`).get()?.n), 1);
  m.close();
});

test('Gast-Übernahme: Eintrag für sheet existiert und läuft fehlerfrei durch (Gäste haben keine Blätter)', () => {
  assert.equal(typeof GUEST_DATA_MERGES.sheet, 'string');
  const m = openDatabase(':memory:');
  m.exec('CREATE TABLE "user" (id TEXT PRIMARY KEY)');
  migrate(m, MIGRATIONS);
  m.exec(`INSERT INTO "user" (id) VALUES ('konto'), ('gast');
    INSERT INTO sheet (id, user_id, module_number, module_version, file_name, kind, size, sha256, status, created_at)
    VALUES ('eigenes', 'konto', '901', 2, 'a.pdf', 'pdf', 5, 'x', 'received', 't');`);
  assert.equal(moveGuestData(m, 'gast', 'konto'), true);
  assert.deepEqual(m.prepare('SELECT id, user_id FROM sheet').all().map((r) => `${r.id}:${r.user_id}`), ['eigenes:konto']);
  m.close();
});

test('Konfiguration: Ablage standardmässig neben der Datenbank, sonst aus STUDYMATE_UPLOADS', () => {
  const base = path.join(fs.realpathSync(os.tmpdir()), 'studymate-config-test');
  assert.equal(readConfig({ STUDYMATE_DB: path.join(base, 'x.db') }).uploadsDir, path.join(base, 'uploads'));
  assert.equal(readConfig({ STUDYMATE_DB: path.join(base, 'x.db'), STUDYMATE_UPLOADS: path.join(base, 'woanders') }).uploadsDir, path.join(base, 'woanders'));
  assert.ok(path.isAbsolute(readConfig({ STUDYMATE_UPLOADS: 'relativ/ablage' }).uploadsDir), 'relativ wird absolut');
  assert.equal(path.basename(readConfig({}).uploadsDir), 'uploads');
});
