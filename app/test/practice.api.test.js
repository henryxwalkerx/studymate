// Üben über die echte HTTP-Schnittstelle: Runden, Antworten, Wiederholung, Stufen, Rundenende,
// keine Lösung vor der Antwort, doppelte Antworten, fremde Runden, getrennte Konten und die
// Übernahme vom Gast ins Konto. Fragen: synthetisch zum Testmodul 901.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import { GUEST_DATA_MERGES } from '../server/guests.js';
import { saveModule } from '../server/modules/store.js';
import { activeQuestions, saveQuestions } from '../server/practice/questions.js';
import { answerRound } from '../server/practice/rounds.js';
import { STAGE_FAMILIAR, STAGE_MASTERED, STAGE_NEW } from '../shared/practice-engine.js';
import { MODULE_901 } from './fixtures/module-901.js';
import { QUESTIONS_901, correctChoice, wrongChoice } from './fixtures/questions-901.js';
import { authClient } from './helpers/auth-client.js';
import { cookiesFrom, request, startTestServer } from './helpers/test-server.js';

/** @type {Awaited<ReturnType<typeof startTestServer>>} */
let server;

before(async () => {
  server = await startTestServer();
  saveQuestions(server.app.db, { source: 'dev', reviewed: false, keyPrefix: 'test:901-2', data: QUESTIONS_901 });
  // 904: vorbereitet, aber ohne Fragen
  saveModule(server.app.db, { ...MODULE_901, number: '904', version: 1, versionLabel: '1.0', title: 'Testmodul Zweitmodul' },
    { sourceFile: 'module-904.js', sourceSha256: 'test' });
});

after(() => server.stop());

const { requestLink, lastToken, verify } = authClient(() => server);

/** @param {string} [cookie] */
const jsonHeaders = (cookie) => ({ 'Content-Type': 'application/json', Origin: server.origin, ...(cookie ? { Cookie: cookie } : {}) });

async function guestCookie() {
  const res = await request(server.port, 'POST', '/api/auth/sign-in/anonymous', { headers: jsonHeaders(), body: '{}' });
  assert.equal(res.status, 200);
  return cookiesFrom(res.headers);
}

/** @param {string} cookie @param {Record<string, unknown>} [body] */
const start = (cookie, body = { module: '901' }) => request(server.port, 'POST', '/api/practice/rounds', {
  headers: jsonHeaders(cookie), body: JSON.stringify(body),
});

/**
 * @param {string} cookie
 * @param {string} roundId
 * @param {number} position
 * @param {number} choice
 * @param {string} [clientId]
 */
const answer = (cookie, roundId, position, choice, clientId = randomUUID()) => request(server.port, 'POST',
  `/api/practice/rounds/${roundId}/answers`, { headers: jsonHeaders(cookie), body: JSON.stringify({ position, choice, clientId }) });

/** @param {string} cookie @param {string} roundId */
const getRound = (cookie, roundId) => request(server.port, 'GET', `/api/practice/rounds/${roundId}`, { headers: { Cookie: cookie } });

/** Nummer der Testfrage aus dem Fragetext */
const questionNumber = (/** @type {string} */ prompt) => Number(/Testfrage (\d+)/.exec(prompt)?.[1]);

test('Ohne Session kein Üben: 401 für Runde, Stand und Antwort', async () => {
  assert.equal((await request(server.port, 'POST', '/api/practice/rounds', { headers: jsonHeaders(), body: '{"module":"901"}' })).status, 401);
  assert.equal((await request(server.port, 'GET', '/api/practice/rounds?module=901')).status, 401);
  assert.equal((await request(server.port, 'GET', '/api/practice/rounds/AAAAAAAAAAAAAAAAAAAAAA')).status, 401);
  const res = await request(server.port, 'POST', '/api/practice/rounds/AAAAAAAAAAAAAAAAAAAAAA/answers', {
    headers: jsonHeaders(), body: JSON.stringify({ position: 0, choice: 0, clientId: randomUUID() }),
  });
  assert.equal(res.status, 401);
});

test('Runde starten: 10 Fragen, gemischte Optionen, keine Lösung und keine Erklärung vor der Antwort', async () => {
  const cookie = await guestCookie();
  const res = await start(cookie);
  assert.equal(res.status, 201, res.text);
  const { round } = res.json;
  assert.equal(round.total, 10);
  assert.equal(round.answered, 0);
  assert.equal(round.finished, false);
  assert.equal(round.last, null);
  assert.deepEqual(Object.keys(round.current).sort(), ['hint', 'isRetry', 'objective', 'options', 'origin', 'position', 'prompt', 'reviewed']);
  assert.equal(round.current.position, 0);
  assert.equal(round.current.options.length, 4);
  assert.equal(round.current.origin, 'dev');
  assert.equal(round.current.reviewed, false);
  assert.equal(typeof round.current.objective.text, 'string');
  // Nur die Zahl richtiger Antworten der Runde, keine Lösung, keine Erklärung
  assert.doesNotMatch(res.text, /Erklärung zu Testfrage|correctChoice|correct_option|explanation/);
  assert.equal(res.headers['cache-control'], 'no-store');
});

test('Antworten: richtig steigt, falsch kommt am Rundenende wieder, Wiederholung zählt nicht für den Aufstieg', async () => {
  const cookie = await guestCookie();
  let { round } = (await start(cookie)).json;
  const first = round.current;

  // Position 0 falsch: kommt hinten dazu
  let res = await answer(cookie, round.id, 0, wrongChoice(first.options));
  assert.equal(res.status, 200, res.text);
  assert.equal(res.json.result.correct, false);
  assert.equal(res.json.result.repeatsLater, true);
  assert.equal(res.json.result.options[res.json.result.correctChoice], `Richtige Antwort ${questionNumber(first.prompt)}`);
  assert.equal(res.json.result.explanation, `Erklärung zu Testfrage ${questionNumber(first.prompt)}.`);
  assert.equal(res.json.round.total, 11);

  // Den Rest richtig beantworten, bis die Wiederholung dran ist
  round = res.json.round;
  while (round.current && !round.current.isRetry) {
    res = await answer(cookie, round.id, round.current.position, correctChoice(round.current.options));
    assert.equal(res.json.result.correct, true);
    assert.deepEqual([res.json.result.stageBefore, res.json.result.stageAfter], [STAGE_NEW, STAGE_FAMILIAR]);
    round = res.json.round;
  }
  assert.equal(round.current.position, 10);
  assert.equal(questionNumber(round.current.prompt), questionNumber(first.prompt), 'die falsch beantwortete Frage kommt wieder');
  res = await answer(cookie, round.id, 10, correctChoice(round.current.options));
  assert.equal(res.json.result.correct, true);
  assert.deepEqual([res.json.result.stageBefore, res.json.result.stageAfter], [STAGE_NEW, STAGE_NEW], 'Wiederholung: kein Aufstieg');

  round = res.json.round;
  assert.equal(round.finished, true);
  assert.equal(round.current, null);
  assert.deepEqual({ answered: round.summary.answered, correct: round.summary.correct, promoted: round.summary.promoted },
    { answered: 11, correct: 10, promoted: 9 });
  assert.equal(round.summary.objectives.reduce((/** @type {number} */ sum, /** @type {any} */ o) => sum + o.answered, 0), 11);
  const done = await answer(cookie, round.id, 11, 0);
  assert.equal(done.status, 409);
  assert.equal(done.json.error, 'round_finished');
});

test('Doppelt gesendet zählt einmal; dieselbe Kennung für eine andere Frage wird abgelehnt', async () => {
  const cookie = await guestCookie();
  const { round } = (await start(cookie)).json;
  const clientId = randomUUID();
  const choice = correctChoice(round.current.options);
  const once = await answer(cookie, round.id, 0, choice, clientId);
  const twice = await answer(cookie, round.id, 0, choice, clientId);
  assert.equal(twice.status, 200);
  assert.deepEqual(twice.json.result, once.json.result);
  assert.equal(twice.json.round.answered, 1);
  const count = server.app.db.prepare('SELECT count(*) AS n FROM answer WHERE round_id = ?').get(round.id);
  assert.equal(Number(count?.n), 1);
  const reused = await answer(cookie, round.id, 1, 0, clientId);
  assert.equal(reused.status, 409);
  assert.equal(reused.json.error, 'client_id_reused');
});

test('Nur die nächste offene Frage: schon beantwortet (anderer Tab) oder ausser der Reihe ergibt 409 mit aktuellem Stand', async () => {
  const cookie = await guestCookie();
  const { round } = (await start(cookie)).json;
  assert.equal((await answer(cookie, round.id, 0, 0)).status, 200);
  const again = await answer(cookie, round.id, 0, 1);
  assert.equal(again.status, 409);
  assert.equal(again.json.error, 'not_current');
  assert.equal(again.json.round.current.position, 1);
  const ahead = await answer(cookie, round.id, 5, 0);
  assert.equal(ahead.status, 409);
});

test('Fremde Runde: 404 für Stand und Antwort; zwei Personen haben getrennte Stände', async () => {
  const owner = await guestCookie();
  const { round } = (await start(owner)).json;
  await answer(owner, round.id, 0, correctChoice(round.current.options));
  const other = await guestCookie();
  assert.equal((await getRound(other, round.id)).status, 404);
  const foreign = await answer(other, round.id, 1, 0);
  assert.equal(foreign.status, 404);
  assert.equal(foreign.json.error, 'round_not_found');
  const fresh = (await start(other)).json.round;
  const stateRows = server.app.db.prepare(`
    SELECT count(*) AS n FROM question_state s JOIN practice_round r ON r.user_id = s.user_id WHERE r.id = ?
  `).get(fresh.id);
  assert.equal(Number(stateRows?.n), 0, 'die zweite Person beginnt ohne Stand');
});

test('Eingaben werden geprüft: Body, Wahl 0–3, Kennung, Modul, Handlungsziel', async () => {
  const cookie = await guestCookie();
  const { round } = (await start(cookie)).json;
  for (const body of [{}, { position: 0, choice: 4, clientId: randomUUID() }, { position: 0, choice: 0, clientId: 'x' },
    { position: -1, choice: 0, clientId: randomUUID() }, { position: 0, choice: 0, clientId: randomUUID(), extra: 1 }]) {
    const res = await request(server.port, 'POST', `/api/practice/rounds/${round.id}/answers`, { headers: jsonHeaders(cookie), body: JSON.stringify(body) });
    assert.equal(res.status, 400, JSON.stringify(body));
  }
  assert.equal((await start(cookie, { module: '902' })).status, 404, 'Modul ohne Beschreibung');
  assert.equal((await start(cookie, { module: '999' })).status, 404);
  assert.equal((await start(cookie, { module: '901', objective: 99 })).status, 400);
  assert.equal((await start(cookie, { module: 'abc' })).status, 400);
  const noQuestions = await start(cookie, { module: '904' });
  assert.equal(noQuestions.status, 200);
  assert.deepEqual(noQuestions.json, { round: null, reason: 'no_questions' });
  const noOrigin = await request(server.port, 'POST', '/api/practice/rounds', { headers: { 'Content-Type': 'application/json', Cookie: cookie }, body: '{"module":"901"}' });
  assert.equal(noOrigin.status, 403);
});

test('Runde nur für ein Handlungsziel und offene Runde wiederfinden', async () => {
  const cookie = await guestCookie();
  const res = await start(cookie, { module: '901', objective: 2 });
  assert.equal(res.status, 201);
  const { round } = res.json;
  assert.equal(round.objective, 2);
  assert.equal(round.total, 4, 'Handlungsziel 2 hat 4 Fragen');
  assert.equal(round.current.objective.number, 2);
  const open = await request(server.port, 'GET', '/api/practice/rounds?module=901', { headers: { Cookie: cookie } });
  assert.equal(open.json.round.id, round.id);
  let current = round;
  while (current.current) current = (await answer(cookie, current.id, current.current.position, correctChoice(current.current.options))).json.round;
  const none = await request(server.port, 'GET', '/api/practice/rounds?module=901', { headers: { Cookie: cookie } });
  assert.deepEqual(none.json, { round: null });
});

test('Stufen über mehrere Runden: «gemeistert» erst in einer späteren Runde, Fehler stuft zurück, alles gemeistert', async () => {
  const cookie = await guestCookie();
  const playRound = async (/** @type {(n: number) => boolean} */ rightFor) => {
    let { round } = (await start(cookie)).json;
    /** @type {Array<{ n: number, before: number, after: number, retry: boolean }>} */
    const log = [];
    while (round?.current) {
      const n = questionNumber(round.current.prompt);
      const choice = rightFor(n) ? correctChoice(round.current.options) : wrongChoice(round.current.options);
      const res = await answer(cookie, round.id, round.current.position, choice);
      log.push({ n, before: res.json.result.stageBefore, after: res.json.result.stageAfter, retry: res.json.result.isRetry });
      round = res.json.round;
    }
    return log;
  };
  // Runde 1: alles richtig → 10 Fragen vertraut
  const one = await playRound(() => true);
  assert.equal(one.length, 10);
  assert.ok(one.every((entry) => entry.before === STAGE_NEW && entry.after === STAGE_FAMILIAR));
  // Runde 2: höchstens 6 vertraute, dazu die 2 neuen, aufgefüllt mit vertrauten → richtig heisst gemeistert
  const two = await playRound((n) => n !== 1);
  for (const entry of two.filter((e) => !e.retry)) {
    if (entry.before === STAGE_FAMILIAR) assert.equal(entry.after, entry.n === 1 ? STAGE_NEW : STAGE_MASTERED, `Frage ${entry.n}`);
    else assert.equal(entry.after, STAGE_FAMILIAR, `Frage ${entry.n}`);
  }
  // Weiter, bis alles gemeistert ist; dann gibt es keine Runde mehr
  for (let i = 0; i < 8; i++) {
    const res = await start(cookie);
    if (!res.json.round) break;
    await playRound(() => true);
  }
  const doneRes = await start(cookie);
  assert.deepEqual(doneRes.json, { round: null, reason: 'all_mastered' });
});

test('Aufstiegssperre: eben falsch beantwortet, danach zu früh richtig zählt nicht', () => {
  const db = server.app.db;
  const now = new Date().toISOString();
  db.prepare(`INSERT INTO "user" (id, name, email, emailVerified, createdAt, updatedAt, isAnonymous)
    VALUES ('lock-user', '', 'lock-user@anon.invalid', 0, ?, ?, 1)`).run(now, now);
  const ids = new Map(activeQuestions(db, { number: '901', version: 2 }).map((q) => [questionNumber(q.prompt), q.id]));
  /** Runde mit fester Reihenfolge und ungemischten Optionen (richtig ist dann Option 0) */
  const makeRound = (/** @type {number[]} */ numbers) => {
    const id = randomUUID().replaceAll('-', '').slice(0, 22);
    db.prepare(`INSERT INTO practice_round (id, user_id, module_number, module_version, objective_number, created_at)
      VALUES (?, 'lock-user', '901', 2, NULL, ?)`).run(id, now);
    numbers.forEach((n, position) => db.prepare(`INSERT INTO round_item (round_id, position, question_id, is_retry, option_order)
      VALUES (?, ?, ?, 0, '[0,1,2,3]')`).run(id, position, Number(ids.get(n))));
    return id;
  };
  /** Spielt eine Runde: true = richtig; gibt pro Antwort [Frage, Stufe vorher, nachher] zurück */
  const play = (/** @type {string} */ roundId, /** @type {boolean[]} */ answers) => answers.map((right, position) => {
    const { status, body } = answerRound(db, { userId: 'lock-user', roundId, position, choice: right ? 0 : 1, clientId: randomUUID() });
    assert.equal(status, 200, JSON.stringify(body));
    const result = /** @type {any} */ (body.result);
    return [questionNumber(result.prompt), result.stageBefore, result.stageAfter];
  });

  // Frage 3 zuletzt falsch, dann gleich richtig: Lösung eben gesehen, kein Aufstieg
  play(makeRound([1, 2, 3]), [true, true, false]);
  assert.deepEqual(play(makeRound([3]), [true]), [[3, STAGE_NEW, STAGE_NEW]]);
  // Danach zählt die nächste richtige Antwort
  assert.deepEqual(play(makeRound([3]), [true]), [[3, STAGE_NEW, STAGE_FAMILIAR]]);

  // Frage 4 falsch, eine andere Antwort dazwischen: noch gesperrt; Frage 5 mit zwei dazwischen: zählt
  play(makeRound([4]), [false]);
  assert.deepEqual(play(makeRound([1, 4]), [true, true]).at(-1), [4, STAGE_NEW, STAGE_NEW]);
  play(makeRound([5]), [false]);
  assert.deepEqual(play(makeRound([1, 2, 5]), [true, true, true]).at(-1), [5, STAGE_NEW, STAGE_FAMILIAR]);
});

test('Gast meldet sich an: Runden, Antworten und Stände gehen ins Konto über', async () => {
  const cookie = await guestCookie();
  const { round } = (await start(cookie)).json;
  await answer(cookie, round.id, 0, correctChoice(round.current.options));
  assert.equal((await requestLink('practice.owner@stu.gbchur.ch', cookie)).status, 200);
  const verified = await verify(lastToken(), cookie);
  assert.equal(verified.status, 302);
  const userCookie = cookiesFrom(verified.headers, cookie);
  const view = await getRound(userCookie, round.id);
  assert.equal(view.status, 200, 'die Runde gehört jetzt dem Konto');
  assert.equal(view.json.round.answered, 1);
  const user = server.app.db.prepare('SELECT id FROM "user" WHERE email = ?').get('practice.owner@stu.gbchur.ch');
  const states = server.app.db.prepare('SELECT stage FROM question_state WHERE user_id = ?').all(String(user?.id));
  assert.deepEqual(states.map((row) => row.stage), [STAGE_FAMILIAR]);
});

test('Übernahme vom Gast deckt jede eigene Tabelle mit user_id ab', () => {
  const db = server.app.db;
  const tables = db.prepare("SELECT name FROM sqlite_schema WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").all()
    .map((row) => String(row.name))
    .filter((name) => db.prepare('SELECT name FROM pragma_table_info(?)').all(name).some((column) => column.name === 'user_id'));
  assert.deepEqual(tables.sort(), Object.keys(GUEST_DATA_MERGES).sort());
});

test('Fragen speichern: zod prüft, Handlungsziel muss existieren, gleiche Schlüssel behalten die ID, fehlende werden zurückgezogen', () => {
  const db = server.app.db;
  const before = activeQuestions(db, { number: '901', version: 2 });
  assert.equal(before.length, 12);
  const sameIds = saveQuestions(db, { source: 'dev', reviewed: false, keyPrefix: 'test:901-2', data: QUESTIONS_901 });
  assert.deepEqual(sameIds, { saved: 12, retired: 0 });
  assert.deepEqual(activeQuestions(db, { number: '901', version: 2 }).map((q) => q.id), before.map((q) => q.id));

  const fewer = { ...QUESTIONS_901, questions: QUESTIONS_901.questions.slice(0, 10) };
  assert.deepEqual(saveQuestions(db, { source: 'dev', reviewed: false, keyPrefix: 'test:901-2', data: fewer }), { saved: 10, retired: 2 });
  assert.equal(activeQuestions(db, { number: '901', version: 2 }).length, 10);
  saveQuestions(db, { source: 'dev', reviewed: false, keyPrefix: 'test:901-2', data: QUESTIONS_901 });
  assert.equal(activeQuestions(db, { number: '901', version: 2 }).length, 12, 'wieder dabei = wieder aktiv');

  const broken = (/** @type {Record<string, unknown>} */ change) => ({ ...QUESTIONS_901, questions: [{ ...QUESTIONS_901.questions[0], ...change }] });
  assert.throws(() => saveQuestions(db, { source: 'dev', reviewed: false, keyPrefix: 'x', data: broken({ objective: 9 }) }), /Handlungsziel fehlt/);
  assert.throws(() => saveQuestions(db, { source: 'dev', reviewed: false, keyPrefix: 'x', data: broken({ options: ['a', 'b', 'c'] }) }));
  assert.throws(() => saveQuestions(db, { source: 'dev', reviewed: false, keyPrefix: 'x', data: broken({ options: ['a', 'A', 'b', 'c'] }) }), /verschieden/);
  assert.throws(() => saveQuestions(db, { source: 'dev', reviewed: false, keyPrefix: 'x', data: broken({ correct: 4 }) }));
  assert.throws(() => saveQuestions(db, { source: 'dev', reviewed: false, keyPrefix: 'x', data: { ...QUESTIONS_901, module: '903' } }), /nicht importiert/);
  assert.equal(activeQuestions(db, { number: '901', version: 2 }).length, 12, 'ungültige Sätze ändern nichts');
});
