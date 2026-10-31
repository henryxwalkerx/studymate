// Moderation ohne Admin-Login (Schritt 12): offene Meldungen nach Frage zusammengefasst und sortiert
// (openReports), Sperren einer Frage (disableQuestion) mit Erledigen ihrer Meldungen, gesperrte Fragen
// in neuen Runden, unbekannte IDs. Dazu die Befehle «npm run reports» und «npm run question:disable»
// als eigene Prozesse auf einer Temp-Datenbank (Ausgabe und Exit-Code). Fragen und Modul synthetisch.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { migrate, openDatabase } from '../server/db.js';
import { MIGRATIONS } from '../server/migrations.js';
import { disableQuestion, openReports } from '../server/moderation.js';
import { saveModule } from '../server/modules/store.js';
import { activeQuestions, questionCounts, saveQuestions } from '../server/practice/questions.js';
import { answerRound, loadRound, roundView, startRound } from '../server/practice/rounds.js';
import { MODULE_901 } from './fixtures/module-901.js';
import { QUESTIONS_901, correctChoice } from './fixtures/questions-901.js';
import { runTool } from './helpers/run-tool.js';

/** @typedef {import('node:sqlite').DatabaseSync} DatabaseSync */

function newDb(file = ':memory:') {
  const db = openDatabase(file);
  // Tabelle von Better Auth, auf die die Migrationen verweisen (hier nur das Nötigste)
  db.exec('CREATE TABLE "user" (id TEXT PRIMARY KEY)');
  migrate(db, MIGRATIONS);
  saveModule(db, MODULE_901, { sourceFile: 'module-901.js', sourceSha256: 'test' });
  saveQuestions(db, { source: 'dev', reviewed: false, keyPrefix: 'test:901-2', data: QUESTIONS_901 });
  db.exec(`INSERT INTO "user" (id) VALUES ('u1'), ('u2'), ('u3'), ('u4'), ('u5')`);
  return db;
}

/** ID der Frage «Testfrage n» @param {DatabaseSync} db @param {number} n */
const questionId = (db, n) => Number(db.prepare('SELECT id FROM question WHERE source_key = ?').get(`test:901-2:t${n}`)?.id);

/**
 * @param {DatabaseSync} db
 * @param {string} userId
 * @param {number} question
 * @param {'wrong_answer' | 'unclear' | 'other'} reason
 * @param {string} at Uhrzeit am 30.10.2026 (UTC), z. B. '10:05'
 * @param {string | null} [resolvedAt]
 */
function report(db, userId, question, reason, at, resolvedAt = null) {
  db.prepare('INSERT INTO report (user_id, question_id, reason, created_at, resolved_at) VALUES (?, ?, ?, ?, ?)')
    .run(userId, question, reason, `2026-10-30T${at}:00.000Z`, resolvedAt);
}

/** @param {DatabaseSync} db */
const snapshot = (db) => ({
  questions: db.prepare('SELECT * FROM question ORDER BY id').all(),
  reports: db.prepare('SELECT * FROM report ORDER BY id').all(),
});

/** Spielt eine Runde zu Ende, immer richtig @param {DatabaseSync} db @param {string} userId @param {number} objective */
function playRound(db, userId, objective) {
  const started = startRound(db, { userId, number: '901', version: 2, objective });
  assert.ok(started.round, `Runde für ${userId}`);
  let round = started.round;
  while (round.current) {
    const result = answerRound(db, {
      userId, roundId: round.id, position: round.current.position, choice: correctChoice(round.current.options), clientId: randomUUID(),
    });
    assert.equal(result.status, 200);
    round = /** @type {any} */ (result.body.round);
  }
  return round.id;
}

/** Fragen einer Runde @param {DatabaseSync} db @param {string} roundId */
const questionsIn = (db, roundId) => db.prepare('SELECT question_id FROM round_item WHERE round_id = ? ORDER BY position').all(roundId)
  .map((row) => Number(row.question_id));

test('openReports: nach Frage zusammengefasst, Gründe gezählt, meiste zuerst, bei Gleichstand die neueste Meldung; Erledigtes zählt nicht', () => {
  const db = newDb();
  const [a, b, c, d, e] = [1, 2, 3, 4, 5].map((n) => questionId(db, n));
  report(db, 'u1', a, 'wrong_answer', '10:01');
  report(db, 'u2', a, 'wrong_answer', '10:03');
  report(db, 'u3', a, 'unclear', '10:05');
  report(db, 'u1', b, 'other', '10:02');
  report(db, 'u2', b, 'other', '10:09');
  report(db, 'u3', b, 'unclear', '10:04');
  report(db, 'u4', c, 'unclear', '10:30');
  report(db, 'u1', d, 'wrong_answer', '10:01');
  report(db, 'u2', d, 'wrong_answer', '10:40', '2026-10-30T11:00:00.000Z');
  report(db, 'u5', e, 'other', '10:50', '2026-10-30T11:00:00.000Z');

  const list = openReports(db);
  assert.deepEqual(list.map((item) => item.questionId), [b, a, c, d], 'Reihenfolge');
  const base = { source: 'dev', module: '901', version: 2, retired: false };
  assert.deepEqual(list[0], {
    ...base, questionId: b, reports: 3, reasons: { wrong_answer: 0, unclear: 1, other: 2 }, objective: 2,
    prompt: 'Testfrage 2: Welche Option ist richtig?', firstAt: '2026-10-30T10:02:00.000Z', lastAt: '2026-10-30T10:09:00.000Z',
  });
  assert.deepEqual(list[1], {
    ...base, questionId: a, reports: 3, reasons: { wrong_answer: 2, unclear: 1, other: 0 }, objective: 1,
    prompt: 'Testfrage 1: Welche Option ist richtig?', firstAt: '2026-10-30T10:01:00.000Z', lastAt: '2026-10-30T10:05:00.000Z',
  });
  assert.equal(list[2].reports, 1);
  // Die erledigte Meldung zählt weder mit noch verschiebt sie «zuletzt»
  assert.deepEqual([list[3].reports, list[3].reasons, list[3].lastAt], [1, { wrong_answer: 1, unclear: 0, other: 0 }, '2026-10-30T10:01:00.000Z']);
  assert.ok(!list.some((item) => item.questionId === e), 'nur erledigte Meldungen: nicht in der Liste');
  assert.deepEqual(openReports(newDb()), [], 'keine Meldungen');
});

test('disableQuestion: Frage zurückgezogen, ihre offenen Meldungen erledigt, andere unberührt; zweimal sperren ändert nichts mehr', () => {
  const db = newDb();
  const [a, b] = [1, 2].map((n) => questionId(db, n));
  report(db, 'u1', a, 'wrong_answer', '10:01');
  report(db, 'u2', a, 'unclear', '10:02');
  report(db, 'u3', a, 'other', '09:00', '2026-10-30T09:30:00.000Z');
  report(db, 'u1', b, 'other', '10:03');
  const first = new Date('2026-10-30T12:00:00.000Z');

  assert.deepEqual(disableQuestion(db, a, first), { found: true, alreadyRetired: false, resolved: 2 });
  const row = db.prepare('SELECT retired_at, updated_at FROM question WHERE id = ?').get(a);
  assert.deepEqual({ ...row }, { retired_at: first.toISOString(), updated_at: first.toISOString() });
  const resolved = db.prepare('SELECT user_id, resolved_at FROM report WHERE question_id = ? ORDER BY user_id').all(a).map((r) => ({ ...r }));
  assert.deepEqual(resolved, [
    { user_id: 'u1', resolved_at: first.toISOString() },
    { user_id: 'u2', resolved_at: first.toISOString() },
    { user_id: 'u3', resolved_at: '2026-10-30T09:30:00.000Z' },
  ], 'früher Erledigtes behält sein Datum');
  assert.deepEqual(openReports(db).map((item) => item.questionId), [b]);
  assert.equal(db.prepare('SELECT resolved_at FROM report WHERE question_id = ?').get(b)?.resolved_at, null);
  assert.equal(db.prepare('SELECT retired_at FROM question WHERE id = ?').get(b)?.retired_at, null);

  // Noch einmal: schon gesperrt, das erste Datum bleibt
  const later = new Date('2026-10-31T08:00:00.000Z');
  assert.deepEqual(disableQuestion(db, a, later), { found: true, alreadyRetired: true, resolved: 0 });
  assert.equal(db.prepare('SELECT retired_at FROM question WHERE id = ?').get(a)?.retired_at, first.toISOString());

  // Wer die gesperrte Frage noch in einer offenen Runde hatte und sie meldet: wieder offen, als «gesperrt» erkennbar
  db.prepare(`INSERT INTO report (user_id, question_id, reason, created_at) VALUES ('u4', ?, 'unclear', '2026-10-31T09:00:00.000Z')`).run(a);
  const reopened = openReports(db).find((item) => item.questionId === a);
  assert.deepEqual([reopened?.reports, reopened?.retired], [1, true]);
  assert.deepEqual(disableQuestion(db, a, later), { found: true, alreadyRetired: true, resolved: 1 });
});

test('disableQuestion mit unbekannter ID: nicht gefunden, nichts geändert', () => {
  const db = newDb();
  report(db, 'u1', questionId(db, 1), 'unclear', '10:00');
  const before = snapshot(db);
  const max = Number(db.prepare('SELECT max(id) AS n FROM question').get()?.n);
  for (const id of [max + 1, 999_999, 0, -1]) {
    assert.deepEqual(disableQuestion(db, id), { found: false, alreadyRetired: false, resolved: 0 }, String(id));
  }
  assert.deepEqual(snapshot(db), before);
});

test('Gesperrte Frage: in keiner neuen Runde mehr (auch nicht für andere), Antworten, Stände und alte Runden bleiben', () => {
  const db = newDb();
  // Handlungsziel 1 hat die Testfragen 1, 4, 7 und 10
  const objectiveOne = [1, 4, 7, 10].map((n) => questionId(db, n));
  const firstRound = playRound(db, 'u1', 1);
  assert.deepEqual(questionsIn(db, firstRound).sort((x, y) => x - y), objectiveOne);
  const target = objectiveOne[1];
  const counts = () => ({
    answers: Number(db.prepare('SELECT count(*) AS n FROM answer WHERE question_id = ?').get(target)?.n),
    states: Number(db.prepare('SELECT count(*) AS n FROM question_state WHERE question_id = ?').get(target)?.n),
  });
  const before = counts();
  assert.deepEqual(before, { answers: 1, states: 1 });
  report(db, 'u1', target, 'wrong_answer', '10:00');

  assert.deepEqual(disableQuestion(db, target), { found: true, alreadyRetired: false, resolved: 1 });

  assert.deepEqual(counts(), before, 'Antwort und Stand bleiben');
  const old = roundView(db, /** @type {any} */ (loadRound(db, 'u1', firstRound)));
  assert.deepEqual([old.total, old.answered, old.finished], [4, 4, true], 'alte Runde unverändert');
  assert.ok(!activeQuestions(db, { number: '901', version: 2 }).some((question) => question.id === target));
  assert.equal(questionCounts(db, { number: '901', version: 2 }).byObjective['1'], 3);
  assert.equal(questionCounts(db, { number: '901', version: 2 }).total, 11);

  for (const userId of ['u1', 'u2']) {
    const started = startRound(db, { userId, number: '901', version: 2, objective: 1 });
    assert.ok(started.round);
    const ids = questionsIn(db, started.round.id);
    assert.equal(ids.length, 3, userId);
    assert.ok(!ids.includes(target), `${userId}: gesperrte Frage in neuer Runde`);
  }
  // Ganze Module: die gesperrte Frage ist auch dort nicht dabei
  const whole = startRound(db, { userId: 'u3', number: '901', version: 2 });
  assert.ok(whole.round);
  assert.ok(!questionsIn(db, whole.round.id).includes(target));
});

// ---------- Befehle im Terminal ----------

const scratch = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'studymate-moderation-'));
after(() => fs.rmSync(scratch, { recursive: true, force: true }));

/**
 * Temp-Datenbank für die Befehle; fill legt Meldungen an, danach wird sie geschlossen.
 * @param {string} name
 * @param {(db: DatabaseSync) => void} [fill]
 */
function dbFile(name, fill = () => {}) {
  const file = path.join(scratch, name, 'studymate.db');
  const db = newDb(file);
  fill(db);
  db.close();
  return file;
}

/** @param {string} file */
const readOnly = (file) => {
  const db = openDatabase(file);
  const result = snapshot(db);
  db.close();
  return result;
};

test('npm run reports: ohne Meldungen ein Satz, sonst jede Frage mit ID, Modul, Gründen, Zeit und Text (lange Texte gekürzt), meiste zuerst', async () => {
  const empty = await runTool('reports.js', [], { STUDYMATE_DB: dbFile('leer') });
  assert.deepEqual(empty, { code: 0, stdout: 'Keine offenen Meldungen.\n', stderr: '' });

  /** @type {number[]} */
  let ids = [];
  const file = dbFile('voll', (db) => {
    ids = [1, 2, 3].map((n) => questionId(db, n));
    db.prepare('UPDATE question SET prompt = ? WHERE id = ?').run(`Sehr lange Frage ${'x'.repeat(100)} Ende`, ids[2]);
    report(db, 'u1', ids[0], 'wrong_answer', '10:01');
    report(db, 'u2', ids[0], 'unclear', '10:05');
    report(db, 'u1', ids[2], 'other', '11:30');
    report(db, 'u1', ids[1], 'other', '09:00', '2026-10-30T09:30:00.000Z');
  });
  const res = await runTool('reports.js', [], { STUDYMATE_DB: file });
  assert.equal(res.code, 0, res.stderr);
  assert.equal(res.stderr, '');
  const long = `Sehr lange Frage ${'x'.repeat(100)} Ende`.slice(0, 87);
  assert.equal(res.stdout, [
    `#${ids[0]}  M901 V2 HZ 1  dev`,
    '    2 Meldungen: 1× Antwort falsch, 1× unklar; zuletzt 2026-10-30 10:05 UTC',
    '    «Testfrage 1: Welche Option ist richtig?»',
    `#${ids[2]}  M901 V2 HZ 3  dev`,
    '    1 Meldung: 1× anderes; zuletzt 2026-10-30 11:30 UTC',
    `    «${long}…»`,
    '',
    '2 Fragen mit offenen Meldungen. Sperren: npm run question:disable -- <id>',
    '',
  ].join('\n'));
  assert.deepEqual(readOnly(file).reports.map((row) => row.resolved_at), [null, null, null, '2026-10-30T09:30:00.000Z'], 'nur gelesen');
});

test('npm run question:disable: sperrt und erledigt Meldungen (auch «#id» und mehrere IDs), meldet schon Gesperrtes; reports zeigt sie nicht mehr', async () => {
  /** @type {number[]} */
  let ids = [];
  const file = dbFile('sperren', (db) => {
    ids = [1, 2, 3].map((n) => questionId(db, n));
    report(db, 'u1', ids[0], 'wrong_answer', '10:01');
    report(db, 'u2', ids[0], 'unclear', '10:02');
    report(db, 'u3', ids[2], 'other', '10:03');
  });
  const res = await runTool('question-disable.js', [`#${ids[0]}`, String(ids[1]), String(ids[2])], { STUDYMATE_DB: file });
  assert.equal(res.code, 0, res.stderr);
  assert.equal(res.stderr, '');
  assert.equal(res.stdout, [
    `✓ #${ids[0]} gesperrt, 2 Meldungen erledigt.`,
    `✓ #${ids[1]} gesperrt.`,
    `✓ #${ids[2]} gesperrt, 1 Meldung erledigt.`,
    '',
  ].join('\n'));
  const after = readOnly(file);
  assert.ok(after.questions.filter((q) => ids.includes(Number(q.id))).every((q) => typeof q.retired_at === 'string'));
  assert.equal(after.questions.filter((q) => q.retired_at !== null).length, 3, 'nur diese drei');
  assert.ok(after.reports.every((r) => typeof r.resolved_at === 'string'));
  assert.equal((await runTool('reports.js', [], { STUDYMATE_DB: file })).stdout, 'Keine offenen Meldungen.\n');

  const again = await runTool('question-disable.js', [String(ids[0])], { STUDYMATE_DB: file });
  assert.deepEqual(again, { code: 0, stdout: `✓ #${ids[0]} war schon gesperrt.\n`, stderr: '' });
});

test('npm run question:disable: unbekannte ID → Exit 1 mit Meldung (bekannte werden trotzdem gesperrt); falsche Aufrufe → Exit 2, nichts geändert', async () => {
  /** @type {number} */
  let known = 0;
  const file = dbFile('unbekannt', (db) => {
    known = questionId(db, 4);
  });
  const res = await runTool('question-disable.js', ['999999', String(known)], { STUDYMATE_DB: file });
  assert.equal(res.code, 1);
  assert.equal(res.stderr, '✗ #999999: Diese Frage gibt es nicht.\n');
  assert.equal(res.stdout, `✓ #${known} gesperrt.\n`);

  const before = readOnly(file);
  const usage = 'Aufruf: npm run question:disable -- <id> [<id> …]   (IDs aus npm run reports)\n';
  for (const args of [[], ['abc'], ['0'], ['-3'], ['1.5'], [''], [String(known), 'x'], ['#']]) {
    const wrong = await runTool('question-disable.js', args, { STUDYMATE_DB: file });
    assert.deepEqual(wrong, { code: 2, stdout: '', stderr: usage }, JSON.stringify(args));
  }
  assert.deepEqual(readOnly(file), before, 'nichts geändert');
});

test('package.json: die Befehle zeigen auf die Werkzeuge', () => {
  const pkg = JSON.parse(fs.readFileSync(path.resolve(import.meta.dirname, '..', 'package.json'), 'utf8'));
  assert.equal(pkg.scripts.reports, 'node tools/reports.js');
  assert.equal(pkg.scripts['question:disable'], 'node tools/question-disable.js');
  assert.equal(pkg.scripts.backup, 'node tools/backup.js');
  assert.equal(pkg.scripts.restore, 'node tools/restore.js');
});

// ---------- Private Fragen und Steuerzeichen ----------

/**
 * Privates Blatt von u1 mit einer eigenen Frage zu Ziel 1 (wie aus der Verarbeitung).
 * @param {DatabaseSync} db
 */
function privateQuestion(db) {
  db.prepare(`INSERT INTO sheet (id, user_id, module_number, module_version, file_name, kind, size, sha256, status, created_at)
    VALUES ('blatt-u1-000000000001', 'u1', '901', 2, 'Privat.txt', 'text', 10, 'x', 'ready', '2026-10-30T08:00:00.000Z')`).run();
  saveQuestions(db, {
    source: 'sheet', reviewed: false, keyPrefix: 'sheet:blatt-u1', owner: { userId: 'u1', sheetId: 'blatt-u1-000000000001' },
    data: { ...QUESTIONS_901, questions: [{ ...QUESTIONS_901.questions[0], key: 'p1', prompt: 'Private Frage aus dem Blatt von u1' }] },
  });
  return Number(db.prepare("SELECT id FROM question WHERE source_key = 'sheet:blatt-u1:p1'").get()?.id);
}

test('openReports: Meldungen zu privaten Fragen aus Blättern erscheinen nicht (das Team sähe sonst den Blattinhalt)', () => {
  const db = newDb();
  const own = privateQuestion(db);
  const shared = questionId(db, 1);
  report(db, 'u1', own, 'unclear', '10:00');
  report(db, 'u1', shared, 'unclear', '10:01');
  assert.deepEqual(openReports(db).map((item) => item.questionId), [shared]);
});

test('npm run reports: Steuerzeichen, Zeilenumbrüche und unsichtbare Zeichen im Fragetext kommen entschärft ins Terminal; private Fragen fehlen', async () => {
  const char = (/** @type {number} */ code) => String.fromCharCode(code);
  const escaped = (/** @type {number} */ code) => `${char(92)}u${code.toString(16).padStart(4, '0')}`;
  // Alte Daten (vor der Bereinigung beim Speichern): ESC-Farbe, Klingel, Zeilenumbruch, Rechts-nach-links, unsichtbares Leerzeichen
  const nasty = `Frage ${char(27)}[31mrot${char(27)}[0m ${char(7)}Klingel${char(10)}#999  M999 gefälscht ${char(0x202e)}links ${char(0x200b)}Ende`;
  /** @type {number} */
  let id = 0;
  const file = dbFile('steuerzeichen', (db) => {
    id = questionId(db, 2);
    db.prepare('UPDATE question SET prompt = ? WHERE id = ?').run(nasty, id);
    report(db, 'u1', id, 'other', '10:00');
    report(db, 'u2', privateQuestion(db), 'unclear', '10:01');
  });
  const res = await runTool('reports.js', [], { STUDYMATE_DB: file });
  assert.equal(res.code, 0, res.stderr);
  const lines = res.stdout.split(char(10));
  assert.equal(lines.length, 6, 'keine zusätzlichen Zeilen (keine gefälschte Meldung)');
  assert.equal(lines[0], `#${id}  M901 V2 HZ 2  dev`);
  assert.equal(lines[2], `    «Frage ${escaped(27)}[31mrot${escaped(27)}[0m ${escaped(7)}Klingel${escaped(10)}#999  M999 gefälscht ${escaped(0x202e)}links ${escaped(0x200b)}Ende»`
    .replace(/^(.{4}«.{87}).+»$/, '$1…»'));
  // Kein einziges Steuer- oder Bidi-Zeichen in der Ausgabe
  const unsafe = [...res.stdout].filter((c) => {
    const code = Number(c.codePointAt(0));
    return c !== char(10) && (code < 32 || (code >= 0x7f && code <= 0x9f) || (code >= 0x200b && code <= 0x200f) || (code >= 0x202a && code <= 0x202e));
  });
  assert.deepEqual(unsafe, []);
  assert.ok(!res.stdout.includes('Private Frage'), 'private Frage nicht im Terminal');
  assert.match(lines[4], /^1 Frage mit offenen Meldungen\./);
});
