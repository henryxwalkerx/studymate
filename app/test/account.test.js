// Gastmodus verlassen über die echte HTTP-Schnittstelle (POST /api/auth/delete-anonymous-user aus
// dem Plugin anonymous von Better Auth): Der Aufruf kommt so durch die Riegel, wie ihn der Browser
// stellt (gleiche Origin, JSON {}); der Gast verschwindet samt Session und allen Zeilen über die
// Fremdschlüssel, andere Gäste und Konten bleiben. Fremde Seiten, Konten, abgelaufene Sessions und
// unpassende Anfragen werden abgelehnt, ohne etwas zu löschen.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import { saveQuestions } from '../server/practice/questions.js';
import { QUESTIONS_901 } from './fixtures/questions-901.js';
import { authClient } from './helpers/auth-client.js';
import { cookiesFrom, request, startTestServer } from './helpers/test-server.js';

/** @type {Awaited<ReturnType<typeof startTestServer>>} */
let server;

before(async () => {
  server = await startTestServer();
  saveQuestions(server.app.db, { source: 'dev', reviewed: false, keyPrefix: 'test:901-2', data: QUESTIONS_901 });
});

after(() => server.stop());

const { sameOrigin, requestLink, lastToken, verify, session } = authClient(() => server);

/** Was fetch aus der eigenen Seite mitschickt (Fetch Metadata) */
const FETCH_METADATA = { 'Sec-Fetch-Site': 'same-origin', 'Sec-Fetch-Mode': 'cors', 'Sec-Fetch-Dest': 'empty' };

/**
 * Gast beenden wie session.js: POST mit JSON-Body {} und dem Cookie des Browsers.
 * @param {string} cookie
 * @param {Record<string, string>} [headers]
 */
const leaveGuestMode = (cookie, headers = { ...sameOrigin(cookie), ...FETCH_METADATA }) => request(server.port, 'POST',
  '/api/auth/delete-anonymous-user', { headers, body: '{}' });

/**
 * Person hinter einem Session-Cookie (aus der Datenbank).
 * @param {string} cookie
 */
function userIdOf(cookie) {
  const pair = cookie.split('; ').find((part) => part.startsWith('better-auth.session_token='));
  const token = decodeURIComponent(pair?.split('=')[1] ?? '').split('.')[0];
  const row = server.app.db.prepare('SELECT "userId" FROM session WHERE token = ?').get(token);
  assert.ok(row, 'Session in der Datenbank');
  return String(row.userId);
}

async function newGuest() {
  const res = await request(server.port, 'POST', '/api/auth/sign-in/anonymous', { headers: sameOrigin(), body: '{}' });
  assert.equal(res.status, 200, res.text);
  const cookie = cookiesFrom(res.headers);
  return { cookie, id: userIdOf(cookie) };
}

/** @param {string} email */
async function newAccount(email) {
  assert.equal((await requestLink(email)).status, 200);
  const cookie = cookiesFrom((await verify(lastToken())).headers);
  return { cookie, id: userIdOf(cookie) };
}

/**
 * Speichert über die API, was man als Gast speichern kann: Modul 901 mit Prüfungsdatum und eine
 * Übungsrunde mit einer Antwort (dabei entsteht auch der Stand der Frage).
 * @param {string} cookie
 */
async function saveEverything(cookie) {
  const headers = sameOrigin(cookie);
  const examDate = new Date(Date.now() + 30 * 24 * 60 * 60_000).toISOString().slice(0, 10);
  assert.equal((await request(server.port, 'POST', '/api/my-modules/901', { headers, body: '{}' })).status, 200);
  const dated = await request(server.port, 'PUT', '/api/my-modules/901/exam-date', { headers, body: JSON.stringify({ examDate }) });
  assert.equal(dated.status, 200, dated.text);
  const started = await request(server.port, 'POST', '/api/practice/rounds', { headers, body: JSON.stringify({ module: '901' }) });
  assert.equal(started.status, 201, started.text);
  const answered = await request(server.port, 'POST', `/api/practice/rounds/${started.json.round.id}/answers`, {
    headers, body: JSON.stringify({ position: 0, choice: 0, clientId: randomUUID() }),
  });
  assert.equal(answered.status, 200, answered.text);
  // «Report a problem» zur beantworteten Frage
  const reported = await request(server.port, 'POST', `/api/practice/rounds/${started.json.round.id}/report`, {
    headers, body: JSON.stringify({ position: 0, reason: 'unclear' }),
  });
  assert.equal(reported.status, 200, reported.text);
}

/** Alle Fremdschlüssel auf "user": Tabelle, Spalte und was beim Löschen passiert */
function referencesToUser() {
  const db = server.app.db;
  return db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").all()
    .flatMap(({ name }) => db.prepare('SELECT "from", on_delete FROM pragma_foreign_key_list(?) WHERE "table" = ?').all(name, 'user')
      .map((fk) => ({ table: String(name), column: String(fk.from), onDelete: String(fk.on_delete) })));
}

/**
 * Zeilen einer Person: der Nutzer selbst, jede Tabelle mit Fremdschlüssel auf "user" und die
 * Fragen ihrer Runden (round_item hängt nur an der Runde).
 * @param {string} userId
 * @param {string[]} roundIds Runden der Person, vor dem Löschen festgehalten
 */
function rowsOf(userId, roundIds) {
  const db = server.app.db;
  /** @type {Record<string, number>} */
  const counts = { user: Number(db.prepare('SELECT count(*) AS n FROM "user" WHERE id = ?').get(userId)?.n) };
  for (const { table, column } of referencesToUser()) {
    counts[table] = Number(db.prepare(`SELECT count(*) AS n FROM "${table}" WHERE "${column}" = ?`).get(userId)?.n);
  }
  const placeholders = roundIds.map(() => '?').join(', ');
  counts.round_item = roundIds.length === 0 ? 0
    : Number(db.prepare(`SELECT count(*) AS n FROM round_item WHERE round_id IN (${placeholders})`).get(...roundIds)?.n);
  return counts;
}

/** @param {string} userId */
const roundsOf = (userId) => server.app.db.prepare('SELECT id FROM practice_round WHERE user_id = ?').all(userId).map((row) => String(row.id));

test('Jeder Fremdschlüssel auf "user" löscht mit (sonst bliebe beim Verlassen etwas liegen)', () => {
  const references = referencesToUser();
  const names = references.map(({ table, column }) => `${table}.${column}`);
  for (const expected of ['session.userId', 'account.userId', 'user_module.user_id', 'practice_round.user_id', 'answer.user_id', 'question_state.user_id',
    'sheet.user_id', 'report.user_id', 'job.requested_by', 'question.owner_user_id']) {
    assert.ok(names.includes(expected), `${expected} fehlt: ${names.join(', ')}`);
  }
  for (const { table, column, onDelete } of references) assert.equal(onDelete, 'CASCADE', `${table}.${column}`);
});

test('Gast verlassen, wie der Browser fragt: Gast, Session und alle seine Zeilen sind weg, andere bleiben', async () => {
  const guest = await newGuest();
  const otherGuest = await newGuest();
  const account = await newAccount('stays.after.guest.leaves@stu.gbchur.ch');
  for (const person of [guest, otherGuest, account]) await saveEverything(person.cookie);

  const guestRounds = roundsOf(guest.id);
  const before = rowsOf(guest.id, guestRounds);
  // Sonst prüfte der Test nichts: Der Gast hat in jeder dieser Tabellen etwas
  for (const table of ['user', 'session', 'user_module', 'practice_round', 'round_item', 'answer', 'question_state', 'report']) {
    assert.ok(before[table] > 0, `${table} vorher leer`);
  }
  const othersBefore = [rowsOf(otherGuest.id, roundsOf(otherGuest.id)), rowsOf(account.id, roundsOf(account.id))];

  const res = await leaveGuestMode(guest.cookie);
  assert.equal(res.status, 200, res.text);
  assert.deepEqual(res.json, { success: true });
  assert.equal(res.headers['cache-control'], 'no-store');
  assert.match(String(res.headers['set-cookie']), /better-auth\.session_token=;[^,]*Max-Age=0/i, 'Cookie gelöscht');

  const left = rowsOf(guest.id, guestRounds);
  assert.deepEqual(Object.entries(left).filter(([, n]) => n > 0), [], 'Zeilen des Gasts übrig');
  assert.deepEqual([rowsOf(otherGuest.id, roundsOf(otherGuest.id)), rowsOf(account.id, roundsOf(account.id))], othersBefore,
    'anderer Gast und Konto unverändert');

  // Das alte Cookie gilt nirgends mehr
  assert.equal((await session(guest.cookie)).user, null);
  const write = await request(server.port, 'POST', '/api/my-modules/901', { headers: sameOrigin(guest.cookie), body: '{}' });
  assert.equal(write.status, 401);
  assert.equal(rowsOf(guest.id, guestRounds).user_module, 0, 'nichts neu angelegt');
  assert.equal((await leaveGuestMode(guest.cookie)).status, 401, 'zweites Mal: keine Session mehr');
  assert.deepEqual((await session(otherGuest.cookie)).user, { isGuest: true, email: null });
  assert.deepEqual((await session(account.cookie)).user, { isGuest: false, email: 'stays.after.guest.leaves@stu.gbchur.ch' });
});

test('Riegel: fremde Seiten, fehlende Origin, falsches Format und zu grosse Anfragen löschen nichts', async () => {
  const guest = await newGuest();
  /** @param {Record<string, string>} headers */
  const withCookie = (headers) => ({ Cookie: guest.cookie, ...headers });
  const refused = [
    ['ohne Origin', withCookie({ 'Content-Type': 'application/json' }), 403, 'INVALID_ORIGIN'],
    ['fremde Origin', withCookie({ 'Content-Type': 'application/json', Origin: 'http://evil.example' }), 403, 'INVALID_ORIGIN'],
    ['fremde Seite (Fetch Metadata)', { ...sameOrigin(guest.cookie), 'Sec-Fetch-Site': 'cross-site', 'Sec-Fetch-Mode': 'no-cors' }, 403, 'CROSS_SITE_REQUEST'],
    ['Nachbar-Subdomain', { ...sameOrigin(guest.cookie), 'Sec-Fetch-Site': 'same-site' }, 403, 'CROSS_SITE_REQUEST'],
    ['Formular statt JSON', { ...sameOrigin(guest.cookie), 'Content-Type': 'application/x-www-form-urlencoded' }, 415, null],
  ];
  for (const [label, headers, status, code] of refused) {
    const res = await leaveGuestMode(guest.cookie, /** @type {Record<string, string>} */ (headers));
    assert.equal(res.status, status, `${label}: ${res.text}`);
    if (code) assert.equal(res.json?.code, code, String(label));
  }
  const big = await request(server.port, 'POST', '/api/auth/delete-anonymous-user', {
    headers: { ...sameOrigin(guest.cookie), 'Content-Length': String(200 * 1024 * 1024) },
  });
  assert.equal(big.status, 413);
  const chunked = await request(server.port, 'POST', '/api/auth/delete-anonymous-user', {
    headers: { ...sameOrigin(guest.cookie), 'Transfer-Encoding': 'chunked' }, body: '{}',
  });
  assert.equal(chunked.status, 411);

  assert.deepEqual((await session(guest.cookie)).user, { isGuest: true, email: null }, 'der Gast ist noch da');
  assert.equal(rowsOf(guest.id, []).user, 1);
});

test('Nur Gäste: Ein Konto wird so nicht gelöscht; ohne oder mit abgelaufener Session 401', async () => {
  const account = await newAccount('not.a.guest@stu.gbchur.ch');
  const asAccount = await leaveGuestMode(account.cookie);
  assert.equal(asAccount.status, 403, asAccount.text);
  assert.equal(asAccount.json?.code, 'USER_IS_NOT_ANONYMOUS');
  assert.equal(asAccount.headers['set-cookie'], undefined);
  assert.deepEqual((await session(account.cookie)).user, { isGuest: false, email: 'not.a.guest@stu.gbchur.ch' });

  const anonymous = await request(server.port, 'POST', '/api/auth/delete-anonymous-user', {
    headers: { ...sameOrigin(), ...FETCH_METADATA }, body: '{}',
  });
  assert.equal(anonymous.status, 401);

  // Abgelaufene Session: nichts gelöscht (alte Gäste räumt cleanupGuests nach 30 Tagen weg)
  const expired = await newGuest();
  const token = decodeURIComponent(expired.cookie.split('; ').find((part) => part.startsWith('better-auth.session_token='))?.split('=')[1] ?? '').split('.')[0];
  server.app.db.prepare('UPDATE session SET "expiresAt" = ? WHERE token = ?').run(new Date(Date.now() - 1000).toISOString(), token);
  assert.equal((await leaveGuestMode(expired.cookie)).status, 401);
  assert.equal(rowsOf(expired.id, []).user, 1);
});

test('Gast, der sich inzwischen angemeldet hat: Das Cookie gehört jetzt dem Konto, nichts wird gelöscht', async () => {
  const guest = await newGuest();
  await saveEverything(guest.cookie);
  assert.equal((await requestLink('was.a.guest@stu.gbchur.ch', guest.cookie)).status, 200);
  const verified = await verify(lastToken(), guest.cookie);
  assert.equal(verified.status, 302, verified.text);
  const accountCookie = cookiesFrom(verified.headers, guest.cookie);
  const accountId = userIdOf(accountCookie);
  const before = rowsOf(accountId, roundsOf(accountId));
  assert.ok(before.user_module > 0 && before.practice_round > 0, 'Gastdaten im Konto');

  const res = await leaveGuestMode(accountCookie);
  assert.equal(res.status, 403);
  assert.equal(res.json?.code, 'USER_IS_NOT_ANONYMOUS');
  assert.deepEqual(rowsOf(accountId, roundsOf(accountId)), before);
});

test('Konto löschen mit Fragen aus Arbeitsblättern, Antworten, Ständen und Meldungen darauf: alles geht über die Fremdschlüssel mit', async () => {
  const account = await newAccount('has.sheet.questions@stu.gbchur.ch');
  const bystander = await newAccount('keeps.everything@stu.gbchur.ch');
  const db = server.app.db;
  // Blatt hochladen (ohne KI bleibt es «received») und private Fragen daraus speichern, wie es die Verarbeitung tut
  const uploaded = await request(server.port, 'POST', '/api/sheets?module=901', {
    headers: { Origin: server.origin, Cookie: account.cookie, 'Content-Type': 'application/octet-stream', 'X-Sheet-Name': 'Blatt.txt' },
    body: `Blatt ${randomUUID()}`,
  });
  assert.equal(uploaded.status, 201, uploaded.text);
  const sheetId = uploaded.json.sheet.id;
  db.prepare('INSERT INTO sheet_text (sheet_id, text) VALUES (?, ?)').run(sheetId, 'gelesener Text');
  saveQuestions(db, {
    source: 'sheet', reviewed: false, keyPrefix: `sheet:${sheetId}`, owner: { userId: account.id, sheetId },
    data: { ...QUESTIONS_901, questions: QUESTIONS_901.questions.map((question) => ({ ...question, key: `q${question.key}` })) },
  });
  const sheetQuestions = db.prepare('SELECT id FROM question WHERE owner_user_id = ?').all(account.id).map((row) => Number(row.id));
  assert.equal(sheetQuestions.length, 12);
  // Üben, bis eine Blatt-Frage beantwortet ist, und sie melden
  const headers = sameOrigin(account.cookie);
  let round = (await request(server.port, 'POST', '/api/practice/rounds', { headers, body: JSON.stringify({ module: '901' }) })).json.round;
  let answeredSheet = false;
  while (!answeredSheet && round.current) {
    const res = await request(server.port, 'POST', `/api/practice/rounds/${round.id}/answers`, {
      headers, body: JSON.stringify({ position: round.current.position, choice: 0, clientId: randomUUID() }),
    });
    assert.equal(res.status, 200, res.text);
    if (res.json.result.origin === 'sheet') {
      answeredSheet = true;
      // Private Fragen lassen sich nicht melden (das Team sähe den Blattinhalt); eine Meldung aus der
      // Zeit davor steht trotzdem in der Datenbank und muss beim Löschen mitgehen
      const reported = await request(server.port, 'POST', `/api/practice/rounds/${round.id}/report`, {
        headers, body: JSON.stringify({ position: round.current.position, reason: 'unclear' }),
      });
      assert.deepEqual([reported.status, reported.json], [400, { error: 'not_reportable' }]);
      const answered = db.prepare('SELECT question_id FROM answer WHERE round_id = ? AND position = ?').get(round.id, round.current.position);
      db.prepare("INSERT INTO report (user_id, question_id, reason, created_at) VALUES (?, ?, 'unclear', ?)")
        .run(account.id, Number(answered?.question_id), new Date().toISOString());
    }
    round = res.json.round;
  }
  assert.ok(answeredSheet, 'eine Blatt-Frage beantwortet');
  await saveEverything(bystander.cookie);
  const ids = JSON.stringify(sheetQuestions);
  const onSheetQuestions = (/** @type {string} */ table) => Number(db.prepare(`SELECT count(*) AS n FROM ${table} WHERE question_id IN (SELECT value FROM json_each(?))`).get(ids)?.n);
  for (const table of ['answer', 'question_state', 'report', 'round_item']) assert.ok(onSheetQuestions(table) > 0, `${table} vorher leer`);
  const rounds = roundsOf(account.id);
  const bystanderBefore = rowsOf(bystander.id, roundsOf(bystander.id));
  const shared = Number(db.prepare('SELECT count(*) AS n FROM question WHERE owner_user_id IS NULL').get()?.n);

  // Konto löschen (wie Better Auth es tut: die Zeile in "user")
  db.prepare('DELETE FROM "user" WHERE id = ?').run(account.id);

  assert.deepEqual(Object.entries(rowsOf(account.id, rounds)).filter(([, n]) => n > 0), [], 'Zeilen des Kontos übrig');
  assert.equal(db.prepare('SELECT count(*) AS n FROM question WHERE id IN (SELECT value FROM json_each(?))').get(ids)?.n, 0, 'private Fragen weg');
  for (const table of ['answer', 'question_state', 'report', 'round_item']) assert.equal(onSheetQuestions(table), 0, table);
  assert.equal(db.prepare('SELECT count(*) AS n FROM sheet_text WHERE sheet_id = ?').get(sheetId)?.n, 0);
  assert.equal(Number(db.prepare('SELECT count(*) AS n FROM question WHERE owner_user_id IS NULL').get()?.n), shared, 'geteilte Fragen bleiben');
  assert.deepEqual(rowsOf(bystander.id, roundsOf(bystander.id)), bystanderBefore, 'anderes Konto unverändert');
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
});
