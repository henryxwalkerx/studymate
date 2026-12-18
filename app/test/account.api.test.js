// Datenschutz über die echte HTTP-Schnittstelle (Schritt 12): Auskunft (GET|HEAD /api/account/export)
// und «Delete my account» (POST /api/account/delete). Zwei Konten und ein Gast mit allem, was man
// speichern kann: Modul mit Prüfungsdatum, Runden, Antworten, Stände, Meldungen, ein gelesenes
// Arbeitsblatt mit privaten Fragen (KI-Ersatz, nie ein echter Aufruf) und ein ungelesenes mit Datei
// auf der Platte und wartendem Job. Der Export enthält genau die eigenen Daten; das Löschen räumt
// jede Zeile und die Dateien weg, lässt alle anderen unberührt und macht jedes Cookie ungültig.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { deleteUser, exportUserData } from '../server/account.js';
import { cleanupGuests } from '../server/guests.js';
import { saveQuestions } from '../server/practice/questions.js';
import { enqueueSheet } from '../server/sheets/process.js';
import { zurichDay } from '../shared/progress.js';
import { QUESTIONS_901 } from './fixtures/questions-901.js';
import { aiQuestions, callResult, fakeAi } from './helpers/ai-fakes.js';
import { authClient } from './helpers/auth-client.js';
import { cookiesFrom, request, startTestServer } from './helpers/test-server.js';

/** @typedef {import('./helpers/ai-fakes.js').FakeCall} FakeCall */
/**
 * @typedef {object} Person
 * @property {string} cookie
 * @property {string} id
 * @property {string | null} email
 * @property {string} marker eindeutiges Stichwort in Blättern und Fragen dieser Person
 * @property {string[]} sheets IDs der Blätter
 */

/** @type {Awaited<ReturnType<typeof startTestServer>>} */
let server;
/** @type {Person} wird gelöscht */
let owner;
/** @type {Person} bleibt unberührt */
let bystander;
/** @type {Person} */
let guest;
/** Zweite Session des Kontos (anderes Gerät) */
let ownerSecondCookie = '';

/** @param {FakeCall} call */
const instructionOf = (call) => String(/** @type {any[]} */ (call.content)[1]?.text);
/** @param {FakeCall} call */
const sheetTextOf = (call) => String(/** @type {any[]} */ (call.content)[0]?.text ?? '');

// KI-Ersatz: Blatt passt zu allen drei Zielen; die Fragen tragen das Stichwort des Blatts, damit
// sich private Fragen verschiedener Personen im Export unterscheiden lassen
const fake = fakeAi((call) => {
  if (instructionOf(call).startsWith('Which learning objectives')) return callResult({ objectives: [1, 2, 3] });
  const marker = /MARKER\w+/.exec(sheetTextOf(call))?.[0] ?? 'ohne';
  const wanted = (/learning objectives: ([\d, ]+)\./.exec(instructionOf(call))?.[1] ?? '').split(', ').map(Number);
  return callResult({ questions: wanted.flatMap((objective) => aiQuestions(objective, 4, marker).map((question) => ({ ...question, objective }))) });
});

const { sameOrigin, requestLink, lastToken, verify, session } = authClient(() => server);

/** @param {string} cookie */
function tokenOf(cookie) {
  const pair = cookie.split('; ').find((part) => part.startsWith('better-auth.session_token='));
  return decodeURIComponent(pair?.split('=')[1] ?? '').split('.')[0];
}

/** @param {string} cookie */
function userIdOf(cookie) {
  const row = server.app.db.prepare('SELECT "userId" FROM session WHERE token = ?').get(tokenOf(cookie));
  assert.ok(row, 'Session in der Datenbank');
  return String(row.userId);
}

/** @param {string} email */
async function signIn(email) {
  assert.equal((await requestLink(email)).status, 200);
  const res = await verify(lastToken());
  assert.equal(res.status, 302, res.text);
  return cookiesFrom(res.headers);
}

/** @param {string} email @param {string} marker @returns {Promise<Person>} */
async function newAccount(email, marker) {
  const cookie = await signIn(email);
  return { cookie, id: userIdOf(cookie), email, marker, sheets: [] };
}

/** @param {string} marker @returns {Promise<Person>} */
async function newGuest(marker) {
  const res = await request(server.port, 'POST', '/api/auth/sign-in/anonymous', { headers: sameOrigin(), body: '{}' });
  assert.equal(res.status, 200, res.text);
  const cookie = cookiesFrom(res.headers);
  return { cookie, id: userIdOf(cookie), email: null, marker, sheets: [] };
}

/**
 * Blatt hochladen wie der Browser (Textdatei).
 * @param {Person} person
 * @param {string} name
 * @param {string} text
 */
async function upload(person, name, text) {
  const res = await request(server.port, 'POST', '/api/sheets?module=901', {
    headers: { Origin: server.origin, Cookie: person.cookie, 'Content-Type': 'application/octet-stream', 'X-Sheet-Name': encodeURIComponent(name) },
    body: text,
  });
  assert.equal(res.status, 201, res.text);
  person.sheets.push(String(res.json.sheet.id));
  return String(res.json.sheet.id);
}

/**
 * Ein gelesenes Blatt: private Fragen, Original nach dem Lesen gelöscht.
 * @param {Person} person
 */
async function addReadSheet(person) {
  await upload(person, `Gelesen ${person.marker}.txt`, `Arbeitsblatt ${person.marker}\nInhalt zum Lernen ${person.marker}.`);
  await server.app.jobs.drain();
}

/**
 * Ein ungelesenes Blatt: Datei auf der Platte, Job wartet (ohne kick und vor keinem drain, damit er
 * liegen bleibt).
 * @param {Person} person
 */
async function addWaitingSheet(person) {
  const saved = { ...server.app.aiSettings };
  server.app.aiSettings.off = true;
  try {
    const waiting = await upload(person, `Wartet ${person.marker}.txt`, `Zweites Blatt ${person.marker}`);
    enqueueSheet(server.app.db, { sheetId: waiting, userId: person.id });
  } finally {
    Object.assign(server.app.aiSettings, saved);
  }
}

/**
 * Speichert über die API: Modul 901 mit Prüfungsdatum, eine ganze Runde (richtig beantwortet) und
 * je eine Meldung zu einer geteilten und, wenn vorhanden, zu einer Blatt-Frage.
 * @param {Person} person
 */
async function practise(person) {
  const headers = sameOrigin(person.cookie);
  const examDate = new Date(Date.now() + 30 * 24 * 60 * 60_000).toISOString().slice(0, 10);
  assert.equal((await request(server.port, 'POST', '/api/my-modules/901', { headers, body: '{}' })).status, 200);
  const dated = await request(server.port, 'PUT', '/api/my-modules/901/exam-date', { headers, body: JSON.stringify({ examDate }) });
  assert.equal(dated.status, 200, dated.text);
  const started = await request(server.port, 'POST', '/api/practice/rounds', { headers, body: JSON.stringify({ module: '901' }) });
  assert.equal(started.status, 201, started.text);
  let round = started.json.round;
  const reported = new Set();
  while (round.current) {
    const { position, options, origin } = round.current;
    const choice = options.findIndex((/** @type {string} */ option) => option.startsWith('Richtig'));
    const res = await request(server.port, 'POST', `/api/practice/rounds/${round.id}/answers`, {
      headers, body: JSON.stringify({ position, choice, clientId: randomUUID() }),
    });
    assert.equal(res.status, 200, res.text);
    if (!reported.has(origin)) {
      reported.add(origin);
      const report = await request(server.port, 'POST', `/api/practice/rounds/${round.id}/report`, {
        headers, body: JSON.stringify({ position, reason: origin === 'sheet' ? 'unclear' : 'wrong_answer' }),
      });
      if (origin === 'sheet') {
        // Private Fragen lassen sich nicht melden (das Team sähe den Blattinhalt). Eine ältere Meldung
        // steht trotzdem in der Datenbank: Export und Löschen müssen sie erfassen
        assert.deepEqual([report.status, report.json], [400, { error: 'not_reportable' }]);
        const answered = server.app.db.prepare('SELECT question_id FROM answer WHERE round_id = ? AND position = ?').get(round.id, position);
        server.app.db.prepare("INSERT INTO report (user_id, question_id, reason, created_at) VALUES (?, ?, 'unclear', ?)")
          .run(person.id, Number(answered?.question_id), new Date().toISOString());
      } else {
        assert.equal(report.status, 200, report.text);
      }
    }
    round = res.json.round;
  }
}

/** Alle Fremdschlüssel auf "user" */
function referencesToUser() {
  const db = server.app.db;
  return db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").all()
    .flatMap(({ name }) => db.prepare('SELECT "from" FROM pragma_foreign_key_list(?) WHERE "table" = ?').all(name, 'user')
      .map((fk) => ({ table: String(name), column: String(fk.from) })));
}

/** @param {string} sql @param {...(string | number)} params */
const count = (sql, ...params) => Number(server.app.db.prepare(sql).get(...params)?.n);
/** @param {string} sql @param {...(string | number)} params */
const column = (sql, ...params) => server.app.db.prepare(sql).all(...params).map((row) => Object.values(row)[0]);

/**
 * Alles, was an einer Person hängt: jede Tabelle mit Fremdschlüssel auf "user" und, was nur
 * mittelbar an ihr hängt (Runden-Einträge, Blatt-Texte, Antworten, Stände und Meldungen auf ihre
 * privaten Fragen, wartende Blatt-Jobs).
 * @param {Person} person
 * @param {{ rounds: string[], questions: number[] }} owned vor dem Löschen festgehalten
 */
function rowsOf(person, owned) {
  /** @type {Record<string, number>} */
  const counts = { user: count('SELECT count(*) AS n FROM "user" WHERE id = ?', person.id) };
  for (const { table, column: col } of referencesToUser()) {
    counts[`${table}.${col}`] = count(`SELECT count(*) AS n FROM "${table}" WHERE "${col}" = ?`, person.id);
  }
  const rounds = JSON.stringify(owned.rounds);
  const questions = JSON.stringify(owned.questions);
  const sheets = JSON.stringify(person.sheets);
  counts.round_item = count('SELECT count(*) AS n FROM round_item WHERE round_id IN (SELECT value FROM json_each(?))', rounds);
  counts.sheet = count('SELECT count(*) AS n FROM sheet WHERE id IN (SELECT value FROM json_each(?))', sheets);
  counts.sheet_text = count('SELECT count(*) AS n FROM sheet_text WHERE sheet_id IN (SELECT value FROM json_each(?))', sheets);
  counts.sheet_jobs = count("SELECT count(*) AS n FROM job WHERE kind = 'sheet' AND substr(target_key, 7) IN (SELECT value FROM json_each(?))", sheets);
  for (const table of ['question', 'answer', 'question_state', 'report', 'round_item']) {
    const col = table === 'question' ? 'id' : 'question_id';
    counts[`${table} (private Fragen)`] = count(`SELECT count(*) AS n FROM ${table} WHERE ${col} IN (SELECT value FROM json_each(?))`, questions);
  }
  return counts;
}

/** @param {Person} person */
const ownedBy = (person) => ({
  rounds: column('SELECT id FROM practice_round WHERE user_id = ?', person.id).map(String),
  questions: column('SELECT id FROM question WHERE owner_user_id = ?', person.id).map(Number),
});

/** @param {Person} person */
const filesOf = (person) => {
  const dir = path.join(server.dir, 'uploads', person.id);
  return fs.existsSync(dir) ? fs.readdirSync(dir) : [];
};

/**
 * Dateien der Datenbank (test.db, -wal, -shm), in denen einer der Werte als Bytes vorkommt.
 * @param {...string} values
 */
function filesContaining(...values) {
  const base = path.join(server.dir, 'test.db');
  return ['', '-wal', '-shm'].map((suffix) => `${base}${suffix}`).filter((file) => fs.existsSync(file))
    .flatMap((file) => {
      const bytes = fs.readFileSync(file);
      return values.filter((value) => bytes.includes(Buffer.from(value, 'utf8'))).map((value) => `${path.basename(file)}: ${value}`);
    });
}

/** @param {string} cookie */
const exportAs = (cookie, method = 'GET') => request(server.port, method, '/api/account/export', { headers: cookie ? { Cookie: cookie } : {} });

/**
 * Konto löschen wie session.js: POST mit {"confirm": true}, eigene Origin, JSON.
 * @param {string} cookie
 * @param {{ headers?: Record<string, string>, body?: string, method?: string }} [options]
 */
const deleteAccount = (cookie, { headers = sameOrigin(cookie), body = '{"confirm":true}', method = 'POST' } = {}) => request(server.port, method,
  '/api/account/delete', { headers, body });

before(async () => {
  server = await startTestServer({ ai: fake.ai, aiSettings: { mbkConsent: true }, startJobs: false });
  saveQuestions(server.app.db, { source: 'dev', reviewed: true, keyPrefix: 'dev:901-2', data: QUESTIONS_901 });
  owner = await newAccount('dana.delete@stu.gbchur.ch', 'MARKERowner');
  bystander = await newAccount('ben.bleibt@stu.gbchur.ch', 'MARKERbystander');
  guest = await newGuest('MARKERguest');
  ownerSecondCookie = await signIn(owner.email ?? '');
  assert.equal(userIdOf(ownerSecondCookie), owner.id, 'zweite Session desselben Kontos');
  for (const person of [owner, bystander]) await addReadSheet(person);
  for (const person of [owner, bystander, guest]) await practise(person);
  for (const person of [owner, bystander]) await addWaitingSheet(person);
});

after(() => server.stop());

test('Vorbereitung: Konto und Vergleichskonto haben in jeder betroffenen Tabelle etwas, Dateien liegen auf der Platte', () => {
  for (const person of [owner, bystander]) {
    const rows = rowsOf(person, ownedBy(person));
    const empty = Object.entries(rows).filter(([, n]) => n === 0).map(([table]) => table);
    // Nur account.userId (Better Auth legt für Anmeldelinks kein Konto bei einem Anbieter an) darf leer sein
    assert.deepEqual(empty.filter((table) => table !== 'account.userId'), [], `leer bei ${person.email}`);
    assert.equal(filesOf(person).length, 1, 'Datei des ungelesenen Blatts');
    assert.equal(count("SELECT count(*) AS n FROM sheet WHERE user_id = ? AND original_deleted = 1 AND status = 'ready'", person.id), 1, 'gelesenes Blatt');
    assert.equal(count("SELECT count(*) AS n FROM job WHERE requested_by = ? AND status = 'queued'", person.id), 1, 'wartender Job');
    assert.equal(count('SELECT count(*) AS n FROM session WHERE "userId" = ?', person.id), person === owner ? 2 : 1);
  }
});

test('Export: genau die eigenen Daten, vollständig, mit Fragetext und ohne Spur anderer Personen oder geheimer Werte', async () => {
  const res = await exportAs(owner.cookie);
  assert.equal(res.status, 200, res.text);
  assert.equal(res.headers['content-type'], 'application/json; charset=utf-8');
  assert.equal(res.headers['cache-control'], 'no-store');
  // Tag in Zürich wie im Server: In UTC scheiterte der Test zwischen 0 und 1 Uhr (Sommerzeit: 2 Uhr)
  const today = zurichDay(new Date());
  assert.equal(res.headers['content-disposition'], `attachment; filename="studymate-data-${today}.json"; filename*=UTF-8''studymate-data-${today}.json`);
  assert.equal(Number(res.headers['content-length']), Buffer.byteLength(res.text));
  const data = res.json;
  assert.deepEqual(Object.keys(data), ['exportedAt', 'about', 'account', 'sessions', 'modules', 'rounds', 'roundItems', 'answers',
    'questionStates', 'sheets', 'sheetQuestions', 'reports', 'jobs']);
  assert.ok(Math.abs(Date.parse(data.exportedAt) - Date.now()) < 60_000, 'exportedAt jetzt');

  // Konto und Sessions (beide Geräte), ohne Token; IP und Browser stehen nicht drin (wie /privacy sagt)
  const user = server.app.db.prepare('SELECT name, createdAt, updatedAt FROM "user" WHERE id = ?').get(owner.id);
  assert.deepEqual(data.account, {
    email: owner.email, name: user?.name ? String(user.name) : null, emailVerified: true, guest: false,
    createdAt: String(user?.createdAt), updatedAt: String(user?.updatedAt),
  });
  assert.equal(data.sessions.length, 2);
  for (const entry of data.sessions) {
    assert.deepEqual(Object.keys(entry).sort(), ['createdAt', 'expiresAt', 'ipAddress', 'updatedAt', 'userAgent']);
    assert.deepEqual([entry.ipAddress, entry.userAgent], [null, null]);
  }

  // Lernen: Modul mit Datum, Runden mit ihren Fragen, jede Antwort mit Fragetext und gewählter Antwort, Stände
  assert.deepEqual(data.modules.map((/** @type {any} */ m) => [m.module, typeof m.examDate, typeof m.lastOpenedAt]), [['901', 'string', 'string']]);
  const rounds = ownedBy(owner).rounds;
  assert.deepEqual(data.rounds.map((/** @type {any} */ r) => r.id).sort(), [...rounds].sort());
  assert.equal(data.roundItems.length, count('SELECT count(*) AS n FROM round_item WHERE round_id IN (SELECT value FROM json_each(?))', JSON.stringify(rounds)));
  for (const item of data.roundItems) {
    assert.deepEqual(Object.keys(item).sort(), ['isRetry', 'isReview', 'position', 'question', 'round']);
    assert.ok(rounds.includes(item.round) && typeof item.isRetry === 'boolean' && typeof item.isReview === 'boolean' && item.question.length > 0);
  }
  assert.equal(data.answers.length, count('SELECT count(*) AS n FROM answer WHERE user_id = ?', owner.id));
  assert.ok(data.answers.length >= 10);
  for (const answer of data.answers) {
    assert.equal(answer.options, undefined, 'keine Optionsliste je Antwort');
    assert.ok(typeof answer.question === 'string' && answer.question.length > 0);
    assert.ok(Number.isInteger(answer.position) && Number.isInteger(answer.stageBefore) && Number.isInteger(answer.stageAfter));
    // Immer richtig geantwortet: Die gewählte Antwort steht als Text drin
    assert.deepEqual([answer.correct, answer.dontKnow, answer.repeatAdded, /^Richtig/.test(answer.chosenAnswer)], [true, false, false, true]);
  }
  assert.ok(data.answers.some((/** @type {any} */ a) => a.question.includes(owner.marker)), 'Antwort auf eine eigene Blatt-Frage');
  assert.ok(data.answers.some((/** @type {any} */ a) => a.question.startsWith('Testfrage')), 'Antwort auf eine geteilte Frage');
  assert.equal(data.questionStates.length, count('SELECT count(*) AS n FROM question_state WHERE user_id = ?', owner.id));
  assert.ok(data.questionStates.every((/** @type {any} */ state) => typeof state.question === 'string' && state.question.length > 0));

  // Blätter mit gelesenem Text und Verarbeitung, private Fragen, Meldungen, Jobs
  assert.deepEqual(data.sheets.map((/** @type {any} */ s) => s.id).sort(), [...owner.sheets].sort());
  const read = data.sheets.find((/** @type {any} */ s) => s.status === 'ready');
  assert.deepEqual([read.version, read.error, read.originalDeleted, read.matchedObjectives, read.questionCount], [2, null, true, [1, 2, 3], 12]);
  assert.match(read.text, /MARKERowner/);
  const waiting = data.sheets.find((/** @type {any} */ s) => s.status === 'received');
  assert.deepEqual([waiting.text, waiting.originalDeleted, waiting.matchedObjectives, waiting.questionCount], [null, false, null, null]);
  assert.equal(data.sheetQuestions.length, count('SELECT count(*) AS n FROM question WHERE owner_user_id = ?', owner.id));
  assert.ok(data.sheetQuestions.length > 0);
  for (const question of data.sheetQuestions) {
    assert.match(question.prompt, /MARKERowner/);
    assert.ok(Array.isArray(question.options) && question.options.length === 4, 'Optionen als Liste');
    assert.ok('hint' in question);
  }
  assert.deepEqual(data.reports.map((/** @type {any} */ r) => [r.reason, r.resolvedAt]).sort(), [['unclear', null], ['wrong_answer', null]]);
  assert.deepEqual(data.jobs.map((/** @type {any} */ j) => [j.kind, j.status, j.error]), [['sheet', 'done', null], ['sheet', 'queued', null]]);
  for (const job of data.jobs) assert.deepEqual(Object.keys(job).sort(), ['createdAt', 'error', 'kind', 'status', 'updatedAt']);

  // Nichts von anderen: weder Adresse noch Stichwort, Blätter, Runden oder IDs; keine Session-Token
  const text = res.text;
  const guestEmail = String(server.app.db.prepare('SELECT email FROM "user" WHERE id = ?').get(guest.id)?.email);
  const foreign = [
    bystander.email, bystander.marker, guest.marker, bystander.id, guest.id, owner.id, guestEmail,
    ...bystander.sheets, ...ownedBy(bystander).rounds, ...ownedBy(guest).rounds,
    ...column('SELECT token FROM session').map(String),
  ];
  for (const value of foreign) assert.ok(!text.includes(String(value)), `Export enthält ${value}`);
});

test('Export: HEAD ohne Inhalt, Gast bekommt seine Daten, ohne Session 401, falsche Methode 405', async () => {
  const head = await exportAs(owner.cookie, 'HEAD');
  assert.equal(head.status, 200);
  assert.equal(head.text, '');
  assert.match(String(head.headers['content-disposition']), /^attachment; filename="studymate-data-\d{4}-\d{2}-\d{2}\.json"/);
  assert.ok(Number(head.headers['content-length']) > 100);

  const asGuest = await exportAs(guest.cookie);
  assert.equal(asGuest.status, 200, asGuest.text);
  assert.equal(asGuest.json.account.guest, true);
  assert.equal(asGuest.json.account.email, null);
  assert.equal(asGuest.json.modules.length, 1);
  assert.equal(asGuest.json.answers.length, count('SELECT count(*) AS n FROM answer WHERE user_id = ?', guest.id));
  assert.deepEqual([asGuest.json.sheets, asGuest.json.sheetQuestions, asGuest.json.jobs], [[], [], []]);
  assert.equal(asGuest.json.account.emailVerified, false);
  assert.equal(asGuest.json.reports.length, 1, 'Meldung zur geteilten Frage');
  // Die interne Adresse des Gasts (Better Auth) und seine ID stehen nicht drin, Fremdes ebenso wenig
  const guestEmail = String(server.app.db.prepare('SELECT email FROM "user" WHERE id = ?').get(guest.id)?.email);
  for (const value of [owner.email, owner.marker, bystander.email, bystander.marker, guestEmail, guest.id]) {
    assert.ok(!asGuest.text.includes(String(value)), String(value));
  }

  const anonymous = await exportAs('');
  assert.equal(anonymous.status, 401);
  assert.deepEqual(anonymous.json, { error: 'not_signed_in' });
  assert.equal((await exportAs('better-auth.session_token=erfunden.signatur')).status, 401);
  const post = await request(server.port, 'POST', '/api/account/export', { headers: sameOrigin(owner.cookie), body: '{}' });
  assert.equal(post.status, 405);
  assert.equal(post.headers.allow, 'GET, HEAD');
});

test('Löschen abgelehnt: falscher Body (400), kein JSON (415), fremde oder fehlende Origin (403), ohne Session (401), Gast (403), GET (405); nichts gelöscht', async () => {
  const before = rowsOf(owner, ownedBy(owner));
  const guestBefore = rowsOf(guest, ownedBy(guest));
  const json = { 'Content-Type': 'application/json' };
  /** @type {Array<[string, Parameters<typeof deleteAccount>[1], number, string | null]>} */
  const refused = [
    ['leerer Body', { body: '{}' }, 400, 'confirmation_required'],
    ['confirm false', { body: '{"confirm":false}' }, 400, 'confirmation_required'],
    ['confirm als Text', { body: '{"confirm":"true"}' }, 400, 'confirmation_required'],
    ['confirm als Zahl', { body: '{"confirm":1}' }, 400, 'confirmation_required'],
    ['zusätzliches Feld', { body: '{"confirm":true,"user":"jemand"}' }, 400, 'confirmation_required'],
    ['Liste', { body: '[true]' }, 400, 'confirmation_required'],
    ['null', { body: 'null' }, 400, 'confirmation_required'],
    ['kaputtes JSON', { body: '{"confirm":tru' }, 400, 'invalid_json'],
    ['Formular statt JSON', { headers: { ...sameOrigin(owner.cookie), 'Content-Type': 'application/x-www-form-urlencoded' }, body: 'confirm=true' }, 415, null],
    ['ohne Origin', { headers: { ...json, Cookie: owner.cookie } }, 403, 'forbidden_origin'],
    ['fremde Origin', { headers: { ...json, Cookie: owner.cookie, Origin: 'http://evil.example' } }, 403, 'forbidden_origin'],
    ['Origin mit anderem Port', { headers: { ...json, Cookie: owner.cookie, Origin: server.origin.replace(/:\d+$/, ':1') } }, 403, 'forbidden_origin'],
    ['GET', { method: 'GET', headers: { Cookie: owner.cookie }, body: undefined }, 405, 'method_not_allowed'],
  ];
  for (const [label, options, status, code] of refused) {
    const res = await deleteAccount(owner.cookie, options);
    assert.equal(res.status, status, `${label}: ${res.text}`);
    if (code) assert.equal(res.json?.error, code, label);
    assert.equal(res.headers['set-cookie'], undefined, `${label}: kein Cookie geändert`);
  }
  const noSession = await deleteAccount('', { headers: sameOrigin() });
  assert.equal(noSession.status, 401);
  assert.deepEqual(noSession.json, { error: 'not_signed_in' });

  const asGuest = await deleteAccount(guest.cookie);
  assert.equal(asGuest.status, 403, asGuest.text);
  assert.deepEqual(asGuest.json, { error: 'account_required' });
  assert.deepEqual((await session(guest.cookie)).user, { isGuest: true, email: null });

  assert.deepEqual(rowsOf(owner, ownedBy(owner)), before, 'Konto unverändert');
  assert.deepEqual(rowsOf(guest, ownedBy(guest)), guestBefore, 'Gast unverändert');
  assert.equal(filesOf(owner).length, 1);
  assert.deepEqual((await session(owner.cookie)).user, { isGuest: false, email: owner.email });
});

test('«Delete my account»: abgemeldet, jede Zeile und jede Datei des Kontos weg, alle anderen unberührt, Fremdschlüssel sauber', async () => {
  const owned = ownedBy(owner);
  const others = [bystander, guest].map((person) => ({ person, owned: ownedBy(person) }));
  const othersBefore = others.map(({ person, owned: o }) => rowsOf(person, o));
  const bystanderFiles = filesOf(bystander);
  const shared = column('SELECT id FROM question WHERE owner_user_id IS NULL ORDER BY id');
  const callsBefore = fake.calls.length;

  const res = await deleteAccount(owner.cookie);
  assert.equal(res.status, 200, res.text);
  assert.deepEqual(res.json, { ok: true });
  assert.equal(res.headers['cache-control'], 'no-store');
  assert.match(String(res.headers['set-cookie']), /better-auth\.session_token=;[^,]*Max-Age=0/i, 'Session-Cookie gelöscht');

  const left = Object.entries(rowsOf(owner, owned)).filter(([, n]) => n > 0);
  assert.deepEqual(left, [], 'Zeilen des Kontos übrig');
  assert.equal(fs.existsSync(path.join(server.dir, 'uploads', owner.id)), false, 'Ordner der Blätter weg');
  // Keine Spur mehr in irgendeiner Tabelle: weder ID noch Adresse noch Stichwort
  const db = server.app.db;
  for (const { name } of db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").all()) {
    const columns = db.prepare('SELECT name FROM pragma_table_info(?)').all(name).map((row) => String(row.name));
    for (const value of [owner.id, owner.email, owner.marker]) {
      const where = columns.map((col) => `instr(CAST("${col}" AS TEXT), ?) > 0`).join(' OR ');
      const n = Number(db.prepare(`SELECT count(*) AS n FROM "${name}" WHERE ${where}`).get(...columns.map(() => String(value)))?.n);
      assert.equal(n, 0, `${name} enthält noch ${value}`);
    }
  }
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
  assert.deepEqual(db.prepare('PRAGMA integrity_check').all().map((row) => row.integrity_check), ['ok']);
  // Auch in den Dateien nichts mehr: weder in der Datenbank noch in -wal/-shm (Checkpoint nach dem Löschen)
  assert.deepEqual(filesContaining(owner.email ?? '', owner.marker, owner.id), []);

  // Andere unberührt: Zeilen, Datei, geteilte Fragen, Sessions
  assert.deepEqual(others.map(({ person, owned: o }) => rowsOf(person, o)), othersBefore);
  assert.deepEqual(filesOf(bystander), bystanderFiles);
  assert.deepEqual(column('SELECT id FROM question WHERE owner_user_id IS NULL ORDER BY id'), shared);
  assert.deepEqual((await session(bystander.cookie)).user, { isGuest: false, email: bystander.email });
  assert.deepEqual((await session(guest.cookie)).user, { isGuest: true, email: null });

  // Beide Cookies des Kontos gelten nirgends mehr
  for (const cookie of [owner.cookie, ownerSecondCookie]) {
    assert.equal((await session(cookie)).user, null);
    assert.equal((await exportAs(cookie)).status, 401);
    assert.equal((await deleteAccount(cookie)).status, 401);
    assert.equal((await request(server.port, 'GET', '/api/sheets?module=901', { headers: { Cookie: cookie } })).status, 401);
  }

  // Der Job des gelöschten Blatts ist weg; der des anderen Kontos läuft weiter
  await server.app.jobs.drain();
  assert.equal(fake.calls.slice(callsBefore).filter((call) => sheetTextOf(call).includes(owner.marker)).length, 0, 'kein KI-Aufruf mehr mit Inhalten des Kontos');
  assert.ok(fake.calls.length > callsBefore, 'Blatt des anderen Kontos verarbeitet');
  assert.equal(count("SELECT count(*) AS n FROM sheet WHERE user_id = ? AND status = 'ready'", bystander.id), 2);
});

test('Danach mit derselben Adresse anmelden: frisches, leeres Konto', async () => {
  const cookie = await signIn(owner.email ?? '');
  const id = userIdOf(cookie);
  assert.notEqual(id, owner.id, 'neue ID');
  assert.deepEqual((await session(cookie)).user, { isGuest: false, email: owner.email });
  const res = await exportAs(cookie);
  assert.equal(res.status, 200);
  const data = res.json;
  assert.equal(data.account.email, owner.email);
  assert.equal(data.sessions.length, 1);
  assert.deepEqual([data.modules, data.rounds, data.roundItems, data.answers, data.questionStates, data.sheets, data.sheetQuestions, data.reports, data.jobs],
    [[], [], [], [], [], [], [], [], []]);
  const modules = await request(server.port, 'GET', '/api/my-modules', { headers: { Cookie: cookie } });
  assert.deepEqual(modules.json.modules, []);
});

test('exportUserData und deleteUser direkt: unbekannte Person → null bzw. false; ungültige IDs löschen keine Ordner', () => {
  const db = server.app.db;
  assert.equal(exportUserData(db, 'gibt-es-nicht'), null);
  const uploadsDir = path.join(server.dir, 'uploads');
  fs.mkdirSync(uploadsDir, { recursive: true });
  const sentinel = path.join(server.dir, 'bleibt.txt');
  fs.writeFileSync(sentinel, 'x');
  for (const id of ['gibt-es-nicht', '..', '.', '', '../uploads', 'a/b']) {
    assert.equal(deleteUser(db, uploadsDir, id), false, id);
  }
  assert.ok(fs.existsSync(sentinel), 'Datei neben der Ablage');
  assert.ok(fs.existsSync(uploadsDir), 'Ablage selbst');
  assert.equal(count('SELECT count(*) AS n FROM "user" WHERE id = ?', bystander.id), 1);
});

test('Seite /privacy: Status 200 mit der Fusszeile, /privacy/ ist eine echte 404', async () => {
  const page = await request(server.port, 'GET', '/privacy');
  assert.equal(page.status, 200);
  assert.match(String(page.headers['content-type']), /^text\/html/);
  assert.match(page.text, /<footer class="site-footer">\s*<a class="text-link" href="\/privacy">Privacy<\/a>\s*<\/footer>/);
  assert.equal((await request(server.port, 'GET', '/privacy/')).status, 404);
});

// ---------- Gelöschtes verschwindet auch aus den Dateien (secure_delete und Checkpoint) ----------

test('Blatt löschen: Name, Text und Fragen des Blatts stehen danach weder in der Datenbank noch in -wal', async () => {
  const marker = `MARKERscrub${randomUUID().slice(0, 8)}`;
  const id = await upload(bystander, `Scrub ${marker}.txt`, `Blatt ${marker} mit Inhalt`);
  await server.app.jobs.drain();
  assert.equal(count("SELECT count(*) AS n FROM question WHERE sheet_id = ? AND prompt LIKE '%' || ? || '%'", id, marker), 12);
  assert.ok(filesContaining(marker).length > 0, 'vorher in den Dateien');
  const res = await request(server.port, 'DELETE', `/api/sheets/${id}`, { headers: { Cookie: bystander.cookie, Origin: server.origin } });
  assert.equal(res.status, 200, res.text);
  assert.deepEqual(filesContaining(marker), []);
});

test('«Leave guest mode»: ID und interne Adresse des Gasts stehen danach weder in der Datenbank noch in -wal', async () => {
  const leaving = await newGuest('MARKERleaving');
  await practise(leaving);
  const email = String(server.app.db.prepare('SELECT email FROM "user" WHERE id = ?').get(leaving.id)?.email);
  assert.ok(filesContaining(leaving.id, email).length > 0, 'vorher in den Dateien');
  const res = await request(server.port, 'POST', '/api/auth/delete-anonymous-user', {
    headers: { ...sameOrigin(leaving.cookie), 'Sec-Fetch-Site': 'same-origin', 'Sec-Fetch-Mode': 'cors', 'Sec-Fetch-Dest': 'empty' }, body: '{}',
  });
  assert.equal(res.status, 200, res.text);
  assert.deepEqual(filesContaining(leaving.id, email), []);
});

test('Gast meldet sich an (Übernahme): ID und interne Adresse des Gasts stehen danach weder in der Datenbank noch in -wal', async () => {
  const merging = await newGuest('MARKERmerging');
  await practise(merging);
  const email = String(server.app.db.prepare('SELECT email FROM "user" WHERE id = ?').get(merging.id)?.email);
  assert.equal((await requestLink('gina.gast@stu.gbchur.ch', merging.cookie)).status, 200);
  const verified = await verify(lastToken(), merging.cookie);
  assert.equal(verified.status, 302, verified.text);
  const accountId = userIdOf(cookiesFrom(verified.headers, merging.cookie));
  assert.notEqual(accountId, merging.id);
  assert.equal(count('SELECT count(*) AS n FROM user_module WHERE user_id = ?', accountId), 1, 'Gastdaten im Konto');
  assert.equal(count('SELECT count(*) AS n FROM "user" WHERE id = ?', merging.id), 0);
  // Better Auth löscht den Gast erst nach onGuestLinked; auch das muss aus den Dateien verschwinden
  assert.deepEqual(filesContaining(merging.id, email, tokenOf(merging.cookie)), []);
});

test('Aufräumen alter Gäste (cleanupGuests): ID und Adresse stehen danach weder in der Datenbank noch in -wal', () => {
  const db = server.app.db;
  const id = `altgast${randomUUID().replaceAll('-', '').slice(0, 16)}`;
  const email = `temp-${id}@alt.example`;
  const old = new Date(Date.now() - 40 * 24 * 60 * 60_000).toISOString();
  db.prepare(`INSERT INTO "user" (id, name, email, emailVerified, createdAt, updatedAt, isAnonymous) VALUES (?, 'Anonymous', ?, 0, ?, ?, 1)`)
    .run(id, email, old, old);
  db.prepare('INSERT INTO user_module (user_id, module_number, exam_date, last_opened_at) VALUES (?, ?, NULL, ?)').run(id, '901', old);
  assert.ok(filesContaining(id, email).length > 0, 'vorher in den Dateien');
  assert.ok(cleanupGuests(db) >= 1);
  assert.equal(count('SELECT count(*) AS n FROM "user" WHERE id = ?', id), 0);
  assert.deepEqual(filesContaining(id, email), []);
});
