// Arbeitsblätter von Anfang bis Ende über die echte HTTP-Schnittstelle (Schritt 10), mit KI-Ersatz
// (synthetische Antworten, nie ein echter Aufruf) und dem echten Leser im Kindprozess: Hochladen
// stellt die Verarbeitung ein und stösst sie an, die Liste zeigt ready mit Zielen und Fragen, das
// Original ist danach weg (404 original_deleted), die Fragen kommen mit Herkunft und Dateiname in
// die nächste Runde (höchstens 3 von 10), ein zweites Konto sieht nichts davon, «Read this sheet»
// (POST /api/sheets/:id/read), Löschen räumt alles weg, kein Blattinhalt im Log, Gast-Übernahme.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { saveQuestions } from '../server/practice/questions.js';
import { QUESTIONS_901 } from './fixtures/questions-901.js';
import { aiError, aiQuestions, callResult, fakeAi, until } from './helpers/ai-fakes.js';
import { authClient, captureConsole } from './helpers/auth-client.js';
import { docxBytes, jpegBytes } from './helpers/sheet-files.js';
import { cookiesFrom, request, startTestServer } from './helpers/test-server.js';

/** @typedef {import('./helpers/ai-fakes.js').FakeCall} FakeCall */
/** @typedef {{ cookie: string, id: string }} Person */

/** @type {Awaited<ReturnType<typeof startTestServer>>} */
let server;
/** @type {Person} */
let owner;
/** @type {Person} */
let other;

/** @param {FakeCall} call */
const instructionOf = (call) => String(/** @type {any[]} */ (call.content)[1]?.text);
/** @param {FakeCall} call */
const sheetTextOf = (call) => String(/** @type {any[]} */ (call.content)[0]?.text ?? '');
/** @param {FakeCall} call */
const isMatch = (call) => instructionOf(call).startsWith('Which learning objectives');

/**
 * Verhalten der KI je nach Stichwort im Blatt (sonst: passt zu allen drei Zielen, je 4 Fragen).
 * @type {Map<string, (call: FakeCall) => unknown>}
 */
const behaviour = new Map();
const fake = fakeAi((call) => {
  for (const [keyword, respond] of behaviour) if (sheetTextOf(call).includes(keyword)) return respond(call);
  if (isMatch(call)) return callResult({ objectives: [1, 2, 3] });
  const wanted = (/learning objectives: ([\d, ]+)\./.exec(instructionOf(call))?.[1] ?? '').split(', ').map(Number);
  return callResult({ questions: wanted.flatMap((objective) => aiQuestions(objective, 4, 'b').map((question) => ({ ...question, objective }))) });
});

const { sameOrigin, requestLink, lastToken, verify } = authClient(() => server);

/** @param {string} cookie */
function userIdOf(cookie) {
  const pair = cookie.split('; ').find((part) => part.startsWith('better-auth.session_token='));
  const token = decodeURIComponent(pair?.split('=')[1] ?? '').split('.')[0];
  const row = server.app.db.prepare('SELECT "userId" FROM session WHERE token = ?').get(token);
  assert.ok(row, 'Session in der Datenbank');
  return String(row.userId);
}

/** @param {string} email @returns {Promise<Person>} */
async function newAccount(email) {
  assert.equal((await requestLink(email)).status, 200);
  const cookie = cookiesFrom((await verify(lastToken())).headers);
  return { cookie, id: userIdOf(cookie) };
}

/** @returns {Promise<Person>} */
async function newGuest() {
  const res = await request(server.port, 'POST', '/api/auth/sign-in/anonymous', { headers: sameOrigin(), body: '{}' });
  assert.equal(res.status, 200, res.text);
  const cookie = cookiesFrom(res.headers);
  return { cookie, id: userIdOf(cookie) };
}

before(async () => {
  server = await startTestServer({ ai: fake.ai, aiSettings: { mbkConsent: true }, startJobs: false });
  saveQuestions(server.app.db, { source: 'dev', reviewed: true, keyPrefix: 'dev:901-2', data: QUESTIONS_901 });
  owner = await newAccount('flow.owner@stu.gbchur.ch');
  other = await newAccount('flow.other@stu.gbchur.ch');
});

after(() => server.stop());

/**
 * KI-Einstellungen vorübergehend ändern.
 * @param {Partial<import('../server/ai/exercises.js').AiSettings>} change
 * @param {() => Promise<void>} fn
 */
async function withSettings(change, fn) {
  const saved = { ...server.app.aiSettings };
  Object.assign(server.app.aiSettings, change);
  try {
    await fn();
  } finally {
    Object.assign(server.app.aiSettings, saved);
  }
}

/**
 * Lädt eine Datei hoch wie der Browser.
 * @param {Person} person
 * @param {string} name
 * @param {Buffer | string} body
 */
function upload(person, name, body) {
  return request(server.port, 'POST', '/api/sheets?module=901', {
    headers: { Origin: server.origin, Cookie: person.cookie, 'Content-Type': 'application/octet-stream', 'X-Sheet-Name': encodeURIComponent(name) },
    body,
  });
}

/** Hochladen und fertig verarbeiten lassen @param {Person} person @param {string} name @param {Buffer | string} body */
async function uploadAndRead(person, name, body) {
  const res = await upload(person, name, body);
  assert.equal(res.status, 201, res.text);
  await server.app.jobs.drain();
  return /** @type {{ id: string }} */ (res.json.sheet);
}

/** @param {Person | null} person */
const list = (person) => request(server.port, 'GET', '/api/sheets?module=901', { headers: person ? { Cookie: person.cookie } : {} });
/** @param {Person} person @param {string} id */
const sheetOf = async (person, id) => (await list(person)).json.sheets.find((/** @type {any} */ sheet) => sheet.id === id);
/** @param {Person} person @param {string} id */
const download = (person, id) => request(server.port, 'GET', `/api/sheets/${id}/file`, { headers: { Cookie: person.cookie } });
/** @param {Person} person @param {string} id */
const remove = (person, id) => request(server.port, 'DELETE', `/api/sheets/${id}`, { headers: { Cookie: person.cookie, Origin: server.origin } });
/**
 * «Read this sheet» / «Try again»
 * @param {Person | null} person
 * @param {string} id
 * @param {{ method?: string, headers?: Record<string, string>, body?: string }} [options]
 */
const readAgain = (person, id, { method = 'POST', headers, body = '{}' } = {}) => request(server.port, method, `/api/sheets/${id}/read`, {
  headers: headers ?? sameOrigin(person?.cookie), ...(method === 'POST' ? { body } : {}),
});
/** @param {Person} person */
const lookup = async (person) => (await request(server.port, 'GET', '/api/modules/901', { headers: { Cookie: person.cookie } })).json;
/** @param {string} id */
const jobsOf = (id) => server.app.db.prepare("SELECT * FROM job WHERE kind = 'sheet' AND target_key = ? ORDER BY id").all(`sheet:${id}`);

/**
 * Spielt eine neue Runde ganz durch (immer die richtige Option, sie beginnt mit «Richtig»), hält
 * Herkunft und Dateiname jeder Frage fest.
 * @param {Person} person
 * @param {{ stopAfter?: number }} [options] nach so vielen Antworten aufhören (Runde bleibt offen)
 */
async function playRound(person, { stopAfter = Infinity } = {}) {
  const started = await request(server.port, 'POST', '/api/practice/rounds', { headers: sameOrigin(person.cookie), body: JSON.stringify({ module: '901' }) });
  assert.equal(started.status, 201, started.text);
  let round = started.json.round;
  /** @type {Array<{ origin: string, sheetName: string | null, prompt: string }>} */
  const seen = [];
  while (round.current && seen.length < stopAfter) {
    const { current } = round;
    seen.push({ origin: current.origin, sheetName: current.sheetName, prompt: current.prompt });
    const choice = current.options.findIndex((/** @type {string} */ option) => /^Richtig/.test(option));
    const res = await request(server.port, 'POST', `/api/practice/rounds/${round.id}/answers`, {
      headers: sameOrigin(person.cookie), body: JSON.stringify({ position: current.position, choice, clientId: randomUUID() }),
    });
    assert.equal(res.status, 200, res.text);
    assert.deepEqual([res.json.result.origin, res.json.result.sheetName], [current.origin, current.sheetName], 'Herkunft auch in der Auswertung');
    round = res.json.round;
  }
  return { round, seen };
}

test('Hochladen mit KI: Job «sheet» eingestellt und sofort angestossen; fertig mit Zielen, Fragen, ohne Original', async () => {
  const res = await upload(owner, 'Woche 1 Subnetting.txt', 'Subnetze und Masken: 255.255.255.0 ist ein /24.\n');
  assert.equal(res.status, 201, res.text);
  assert.equal(res.json.sheet.status, 'received');
  const { id } = res.json.sheet;
  const [job] = jobsOf(id);
  assert.deepEqual([job.kind, job.requested_by], ['sheet', owner.id]);
  // Ohne Takt (startJobs false) läuft der Job nur, weil der Upload den Runner anstösst
  await until(() => jobsOf(id)[0].status === 'done', 10_000);

  const listed = await list(owner);
  assert.equal(listed.json.reading, true);
  const sheet = await sheetOf(owner, id);
  assert.deepEqual({ ...sheet, createdAt: '' }, {
    id, name: 'Woche 1 Subnetting.txt', kind: 'text', size: res.json.sheet.size, status: 'ready', version: 2, createdAt: '',
    error: null, matchedObjectives: [1, 2, 3], questionCount: 12, originalDeleted: true,
    job: { status: 'done', error: null, nextAttemptAt: null },
  });
  assert.equal(fs.existsSync(path.join(server.dir, 'uploads', owner.id, id)), false);
  const gone = await download(owner, id);
  assert.deepEqual([gone.status, gone.json], [404, { error: 'original_deleted' }]);
  // Für andere sieht das Blatt aus wie ein unbekanntes (verrät nicht, dass es existiert)
  const foreign = await download(other, id);
  assert.deepEqual([foreign.status, foreign.json], [404, { error: 'sheet_not_found' }]);
  assert.deepEqual(foreign.text, (await download(other, 'B'.repeat(22))).text);
});

test('Nächste Runde: höchstens 3 von 10 Fragen aus dem Blatt, mit origin «sheet» und Dateinamen; Zählung und Fortschritt enthalten sie', async () => {
  // Das Blatt aus dem vorigen Test: 12 private Fragen neben 12 geteilten
  const module = await lookup(owner);
  assert.equal(module.practice.total, 24);
  assert.deepEqual(module.practice.byObjective, { 1: 8, 2: 8, 3: 8 });
  assert.deepEqual(module.progress.objectives.map((/** @type {any} */ objective) => objective.questions), [8, 8, 8]);

  for (let i = 0; i < 2; i++) {
    const { round, seen } = await playRound(owner);
    assert.equal(round.finished, true);
    assert.equal(seen.length, 10);
    const fromSheet = seen.filter((item) => item.origin === 'sheet');
    assert.equal(fromSheet.length, 3, `Runde ${i + 1}: ${fromSheet.length} Blatt-Fragen`);
    for (const item of fromSheet) assert.equal(item.sheetName, 'Woche 1 Subnetting.txt');
    for (const item of seen.filter((entry) => entry.origin !== 'sheet')) assert.deepEqual([item.origin, item.sheetName], ['dev', null]);
  }
  // Die beantworteten Blatt-Fragen zählen im eigenen Fortschritt
  const progress = (await lookup(owner)).progress;
  assert.equal(progress.answered, 20);
});

test('Ein zweites Konto sieht nichts davon: Runden, Zählung, Fortschritt, Liste, Download, Löschen, erneut lesen', async () => {
  const module = await lookup(other);
  assert.equal(module.practice.total, 12);
  assert.deepEqual(module.progress.objectives.map((/** @type {any} */ objective) => objective.questions), [4, 4, 4]);
  for (let i = 0; i < 2; i++) {
    const { seen } = await playRound(other);
    assert.ok(seen.every((item) => item.origin === 'dev' && item.sheetName === null), JSON.stringify(seen));
  }
  const listed = await list(other);
  assert.ok(listed.json.sheets.every((/** @type {any} */ sheet) => !sheet.name.startsWith('Woche 1')));
  const [ownerSheet] = (await list(owner)).json.sheets;
  for (const res of [await download(other, ownerSheet.id), await remove(other, ownerSheet.id), await readAgain(other, ownerSheet.id)]) {
    assert.deepEqual([res.status, res.json], [404, { error: 'sheet_not_found' }]);
  }
  assert.equal((await sheetOf(owner, ownerSheet.id)).status, 'ready', 'unverändert');
});

test('«Read this sheet»: ohne KI kein Job beim Hochladen (409 reading_unavailable), mit KI 202; fertig oder beschäftigt → 409 not_retryable', async () => {
  /** @type {string} */
  let id = '';
  await withSettings({ mbkConsent: false }, async () => {
    const res = await upload(owner, 'Ohne KI.txt', `Ohne KI ${randomUUID()}`);
    assert.equal(res.status, 201, res.text);
    id = res.json.sheet.id;
    assert.equal(jobsOf(id).length, 0, 'ohne nutzbare KI kein Job');
    const listed = await list(owner);
    assert.equal(listed.json.reading, false);
    assert.deepEqual([(await sheetOf(owner, id)).status, (await sheetOf(owner, id)).job], ['received', null]);
    const refused = await readAgain(owner, id);
    assert.deepEqual([refused.status, refused.json], [409, { error: 'reading_unavailable' }]);
    assert.equal(jobsOf(id).length, 0);
  });

  // Riegel: ohne Session, Gast, unbekannt, falsche Methode, fremde Seite, kein JSON
  const guest = await newGuest();
  assert.equal((await readAgain(null, id)).status, 401);
  assert.deepEqual((await readAgain(guest, id)).json, { error: 'sheet_not_found' });
  assert.equal((await readAgain(owner, 'C'.repeat(22))).status, 404);
  assert.equal((await readAgain(owner, id, { method: 'GET', headers: { Cookie: owner.cookie } })).status, 405);
  assert.equal((await readAgain(owner, id, { headers: { 'Content-Type': 'application/json', Cookie: owner.cookie } })).status, 403);
  assert.equal((await readAgain(owner, id, { headers: { ...sameOrigin(owner.cookie), 'Content-Type': 'text/plain' } })).status, 415);
  assert.equal(jobsOf(id).length, 0, 'nichts eingereiht');

  const accepted = await readAgain(owner, id);
  assert.deepEqual([accepted.status, accepted.json], [202, { ok: true }]);
  await until(() => jobsOf(id).at(-1)?.status === 'done', 10_000);
  assert.equal((await sheetOf(owner, id)).status, 'ready');
  const again = await readAgain(owner, id);
  assert.deepEqual([again.status, again.json], [409, { error: 'not_retryable' }]);

  // Gescheitert (Ablehnung) → «Try again» → fertig; solange es wartet (Ratenlimit): beschäftigt
  behaviour.set('ABLEHNEN', () => {
    throw aiError('refusal');
  });
  const refused = await uploadAndRead(owner, 'Abgelehnt.txt', `ABLEHNEN ${randomUUID()}`);
  assert.deepEqual([(await sheetOf(owner, refused.id)).status, (await sheetOf(owner, refused.id)).error], ['failed', 'refusal']);
  behaviour.set('ABLEHNEN', () => {
    throw aiError('rate_limited');
  });
  assert.equal((await readAgain(owner, refused.id)).status, 202);
  await server.app.jobs.drain();
  const waiting = await sheetOf(owner, refused.id);
  assert.deepEqual([waiting.job.status, waiting.job.error, typeof waiting.job.nextAttemptAt], ['queued', 'rate_limited', 'string']);
  assert.deepEqual((await readAgain(owner, refused.id)).json, { error: 'not_retryable' });
  behaviour.delete('ABLEHNEN');
});

test('Löschen über die API: Datei, Text, Fragen, offene Einträge und wartender Job verschwinden; Antworten und Statistik bleiben', async () => {
  const person = await newAccount('flow.delete@stu.gbchur.ch');
  const sheet = await uploadAndRead(person, 'Wird gelöscht.docx', docxBytes(`Blatt zum Löschen ${randomUUID()}`));
  assert.equal((await sheetOf(person, sheet.id)).questionCount, 12);
  // Runde anfangen und die ersten Fragen beantworten, bis eine aus dem Blatt dabei war
  let state = await playRound(person, { stopAfter: 1 });
  while (!state.seen.some((item) => item.origin === 'sheet')) {
    if (!state.round.current) state = await playRound(person, { stopAfter: 1 });
    else {
      const { current } = state.round;
      const choice = current.options.findIndex((/** @type {string} */ option) => /^Richtig/.test(option));
      const res = await request(server.port, 'POST', `/api/practice/rounds/${state.round.id}/answers`, {
        headers: sameOrigin(person.cookie), body: JSON.stringify({ position: current.position, choice, clientId: randomUUID() }),
      });
      state = { round: res.json.round, seen: [...state.seen, { origin: current.origin, sheetName: current.sheetName, prompt: current.prompt }] };
    }
  }
  const roundId = state.round.id;
  const db = server.app.db;
  const before = await lookup(person);
  assert.equal(before.practice.total, 24);
  const answers = db.prepare('SELECT * FROM answer WHERE user_id = ? ORDER BY id').all(person.id);
  const questionIds = db.prepare('SELECT id FROM question WHERE sheet_id = ?').all(sheet.id).map((row) => Number(row.id));
  assert.equal(questionIds.length, 12);

  // Ein zweites Blatt wartet aufs Budget: Datei noch da, Job eingereiht
  const waitingName = `Wartet ${randomUUID()}.jpg`;
  /** @type {string} */
  let waitingId = '';
  // 2,5 USD: Der Anteil der Person (USER_BUDGET_SHARE) reicht für ein Foto, das Tagesbudget aller nach 2 USD nicht mehr
  await withSettings({ dailyBudgetUsd: 2.5 }, async () => {
    db.prepare(`INSERT INTO generation (kind, target_key, model, effort, prompt_version, cost_usd_est, outcome, created_at)
      VALUES ('generate', 'mv:999:1', 'claude-opus-5-5', 'medium', 'exercises-1', 2.0, 'ok', ?)`).run(new Date().toISOString());
    waitingId = (await uploadAndRead(person, waitingName, jpegBytes(waitingName))).id;
  });
  db.prepare("DELETE FROM generation WHERE target_key = 'mv:999:1'").run();
  assert.deepEqual([jobsOf(waitingId)[0].status, jobsOf(waitingId)[0].error], ['queued', 'budget']);
  const waitingFile = path.join(server.dir, 'uploads', person.id, waitingId);
  assert.ok(fs.existsSync(waitingFile));

  const deleted = await remove(person, sheet.id);
  assert.deepEqual([deleted.status, deleted.json], [200, { ok: true }]);
  assert.equal(await sheetOf(person, sheet.id), undefined);
  assert.equal(db.prepare('SELECT 1 FROM sheet_text WHERE sheet_id = ?').get(sheet.id), undefined);
  for (const id of questionIds) {
    const row = /** @type {Record<string, any>} */ (db.prepare('SELECT * FROM question WHERE id = ?').get(id));
    assert.deepEqual([row.prompt, row.options, row.explanation, row.sheet_id, typeof row.retired_at], ['', '[]', '', null, 'string']);
  }
  // Die offene Runde läuft ohne die Blatt-Fragen weiter; die Antworten bleiben
  const round = (await request(server.port, 'GET', `/api/practice/rounds/${roundId}`, { headers: { Cookie: person.cookie } })).json.round;
  if (round.current) assert.equal(round.current.origin, 'dev');
  const open = db.prepare(`SELECT count(*) AS n FROM round_item ri JOIN question q ON q.id = ri.question_id
    WHERE ri.round_id = ? AND q.retired_at IS NOT NULL AND NOT EXISTS (SELECT 1 FROM answer a WHERE a.round_id = ri.round_id AND a.position = ri.position)`).get(roundId);
  assert.equal(open?.n, 0, 'keine offenen Einträge mit gelöschten Fragen');
  assert.deepEqual(db.prepare('SELECT * FROM answer WHERE user_id = ? ORDER BY id').all(person.id), answers);
  const after = await lookup(person);
  assert.equal(after.practice.total, 12);
  assert.equal(after.progress.answered, before.progress.answered, 'Statistik bleibt');

  // Das wartende Blatt: Datei weg, Job abgebrochen
  assert.equal((await remove(person, waitingId)).status, 200);
  assert.equal(fs.existsSync(waitingFile), false);
  assert.deepEqual([jobsOf(waitingId)[0].status, jobsOf(waitingId)[0].error], ['failed', 'deleted']);
  assert.deepEqual((await list(person)).json.sheets, []);
});

test('Kein Blattinhalt im Terminal: Hochladen, Lesen, Fehler, Üben und Löschen schreiben nichts davon ins Log', async () => {
  const marker = `GEHEIM-${randomUUID()}`;
  behaviour.set(`ABGELEHNT ${marker}`, () => {
    throw aiError('rejected');
  });
  const lines = await captureConsole(async () => {
    const person = await newAccount('flow.log@stu.gbchur.ch');
    const ok = await uploadAndRead(person, 'Notizen.txt', `Notizen ${marker}`);
    const refused = await uploadAndRead(person, 'Abgelehnt.txt', `ABGELEHNT ${marker}`);
    // DOCX, das die Erkennung besteht, sich aber nicht lesen lässt
    const broken = docxBytes(marker);
    const header = broken.indexOf('word/document.xml<?xml') - 30;
    broken.fill(0, header, header + 4);
    const unreadable = await uploadAndRead(person, 'Kaputt.docx', broken);
    assert.deepEqual([(await sheetOf(person, unreadable.id)).status, (await sheetOf(person, unreadable.id)).error], ['failed', 'unreadable']);
    assert.equal((await sheetOf(person, refused.id)).error, 'rejected');
    await playRound(person);
    await list(person);
    for (const sheet of [ok, refused, unreadable]) assert.equal((await remove(person, sheet.id)).status, 200);
  });
  behaviour.clear();
  assert.ok(!lines.some((line) => line.includes(marker)), lines.join('\n'));
  assert.ok(!lines.some((line) => /^Fehler bei|^Job /.test(line)), `kein Serverfehler: ${lines.join('\n')}`);
});

test('Gäste haben keine Blätter; die Übernahme beim Login lässt die privaten Fragen beim Konto und sieht vorher keine', async () => {
  const person = await newAccount('flow.merge@stu.gbchur.ch');
  await uploadAndRead(person, 'Eigenes Blatt.txt', `Eigenes Blatt ${randomUUID()}`);
  const own = server.app.db.prepare('SELECT id FROM question WHERE owner_user_id = ?').all(person.id).map((row) => Number(row.id));
  assert.equal(own.length, 12);

  const guest = await newGuest();
  // Als Gast: keine fremden privaten Fragen, keine Blätter
  assert.equal((await lookup(guest)).practice.total, 12);
  const { seen } = await playRound(guest);
  assert.ok(seen.every((item) => item.origin === 'dev'));
  assert.equal((await upload(guest, 'Gast.txt', 'Gast')).status, 403);

  // Anmelden im selben Browser: Gastdaten gehen ans Konto
  const lines = await captureConsole(async () => {
    assert.equal((await requestLink('flow.merge@stu.gbchur.ch', guest.cookie)).status, 200);
    const verified = await verify(lastToken(), guest.cookie);
    assert.equal(verified.status, 302, verified.text);
  });
  assert.ok(!lines.some((line) => line.includes('nicht übernommen')), lines.join('\n'));
  const db = server.app.db;
  assert.equal(db.prepare('SELECT count(*) AS n FROM "user" WHERE id = ?').get(guest.id)?.n, 0, 'Gast weg');
  assert.equal(db.prepare('SELECT count(*) AS n FROM answer WHERE user_id = ?').get(person.id)?.n, 10, 'Antworten des Gasts beim Konto');
  assert.deepEqual(db.prepare('SELECT id FROM question WHERE owner_user_id = ?').all(person.id).map((row) => Number(row.id)), own);
  assert.equal(db.prepare('SELECT count(*) AS n FROM question WHERE owner_user_id = ?').get(guest.id)?.n, 0);
});
