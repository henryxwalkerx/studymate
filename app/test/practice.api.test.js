// Üben über die echte HTTP-Schnittstelle: Runden, Antworten, Wiederholung, Stufen, Rundenende,
// keine Lösung vor der Antwort, doppelte Antworten, fremde Runden, getrennte Konten und die
// Übernahme vom Gast ins Konto. Fragen: synthetisch zum Testmodul 901.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import { GUEST_DATA_MERGES, moveGuestData } from '../server/guests.js';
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
  assert.deepEqual(Object.keys(round.current).sort(), [
    'hint', 'isRetry', 'isReview', 'language', 'objective', 'options', 'origin', 'position', 'prompt', 'reviewed', 'sheetName',
  ]);
  assert.equal(round.current.position, 0);
  assert.equal(round.current.options.length, 4);
  assert.equal(round.current.origin, 'dev');
  assert.equal(round.current.sheetName, null, 'keine Frage aus einem Arbeitsblatt');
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
  // Runde 2: Frage 1 falsch, alles andere richtig. Die Erwartung folgt aus der Stufe vorher; welche
  // Fragen die Auswahl trifft, ist Zufall (Frage 1 kann in Runde 1 gefehlt haben)
  const two = await playRound((n) => n !== 1);
  for (const entry of two.filter((e) => !e.retry)) {
    const expected = entry.n === 1
      ? Math.max(STAGE_NEW, entry.before - 1)
      : (entry.before === STAGE_FAMILIAR ? STAGE_MASTERED : STAGE_FAMILIAR);
    assert.equal(entry.after, expected, `Frage ${entry.n}: Stufe ${entry.before} → ${entry.after}`);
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

test('Mischen: Die richtige Option steht mal hier, mal dort; jede Reihenfolge ist eine Permutation von 0–3', async () => {
  const cookie = await guestCookie();
  /** @type {Set<number>} */
  const places = new Set();
  for (let i = 0; i < 6; i++) {
    let { round } = (await start(cookie)).json;
    if (!round) break;
    while (round.current) {
      places.add(correctChoice(round.current.options));
      // Jede zweite falsch beantworten: so entstehen auch Wiederholungen
      const choice = round.current.position % 2 ? wrongChoice(round.current.options) : correctChoice(round.current.options);
      round = (await answer(cookie, round.id, round.current.position, choice)).json.round;
    }
  }
  assert.deepEqual([...places].sort(), [0, 1, 2, 3], 'alle vier Plätze kommen vor');
  const orders = server.app.db.prepare('SELECT option_order, is_retry FROM round_item').all();
  assert.ok(orders.some((row) => row.is_retry === 1), 'auch Wiederholungen geprüft');
  for (const row of orders) assert.deepEqual([...JSON.parse(String(row.option_order))].sort(), [0, 1, 2, 3]);
});

test('Konten getrennt: Wer alles gemeistert hat, ändert nichts an der Runde einer anderen Person', async () => {
  const done = await guestCookie();
  for (let i = 0; i < 10; i++) {
    let { round } = (await start(done)).json;
    if (!round) break;
    while (round.current) round = (await answer(done, round.id, round.current.position, correctChoice(round.current.options))).json.round;
  }
  assert.deepEqual((await start(done)).json, { round: null, reason: 'all_mastered' });
  const doneStates = () => server.app.db.prepare(`SELECT s.question_id, s.stage FROM question_state s
    JOIN session ss ON ss.userId = s.user_id WHERE ss.token = ? ORDER BY s.question_id`).all(decodeURIComponent(done.split('=')[1].split('.')[0]));
  const before = doneStates();
  const other = await guestCookie();
  const { round } = (await start(other)).json;
  assert.equal(round.total, 10);
  const res = await answer(other, round.id, 0, wrongChoice(round.current.options));
  assert.equal(res.json.result.stageBefore, STAGE_NEW);
  assert.deepEqual(doneStates(), before, 'die Stände der ersten Person bleiben');
});

test('Oft falsch beantwortete Fragen dieser Sitzung kommen in der nächsten Runde vor', async () => {
  const cookie = await guestCookie();
  let { round } = (await start(cookie)).json;
  /** @type {Set<number>} */
  const missed = new Set();
  while (round.current) {
    const n = questionNumber(round.current.prompt);
    // Die ersten drei Fragen der Runde falsch (Wiederholungen dann richtig)
    const wrong = !round.current.isRetry && round.current.position < 3;
    if (wrong) missed.add(n);
    round = (await answer(cookie, round.id, round.current.position, wrong ? wrongChoice(round.current.options) : correctChoice(round.current.options))).json.round;
  }
  const next = (await start(cookie)).json.round;
  // 7 vertraute (davon 6 Plätze), 3 falsch beantwortete und 2 ungesehene neue: die 3 kommen zuerst
  const items = server.app.db.prepare('SELECT q.prompt FROM round_item ri JOIN question q ON q.id = ri.question_id WHERE ri.round_id = ?').all(next.id);
  const numbers = new Set(items.map((row) => questionNumber(String(row.prompt))));
  for (const n of missed) assert.ok(numbers.has(n), `Frage ${n} fehlt in der nächsten Runde`);
});

test('Eine offene Runde pro Modul: gleiche Auswahl geht weiter, andere bricht ab (ohne Antworten gelöscht)', async () => {
  const cookie = await guestCookie();
  const first = await start(cookie);
  assert.equal(first.status, 201);
  const again = await start(cookie);
  assert.equal(again.status, 200);
  assert.equal(again.json.resumed, true);
  assert.equal(again.json.round.id, first.json.round.id);

  // Andere Auswahl ohne Antworten: die alte Runde verschwindet
  const objective = await start(cookie, { module: '901', objective: 2 });
  assert.equal(objective.status, 201);
  assert.equal((await getRound(cookie, first.json.round.id)).status, 404);

  // Mit Antwort: die alte bleibt als abgebrochen stehen und nimmt keine Antworten mehr an
  const answered = objective.json.round;
  await answer(cookie, answered.id, 0, correctChoice(answered.current.options));
  const whole = await start(cookie);
  assert.equal(whole.status, 201);
  const old = (await getRound(cookie, answered.id)).json.round;
  assert.equal(old.abandoned, true);
  const late = await answer(cookie, answered.id, 1, 0);
  assert.equal(late.status, 409);
  assert.equal(late.json.error, 'round_abandoned');
  const open = await request(server.port, 'GET', '/api/practice/rounds?module=901', { headers: { Cookie: cookie } });
  assert.equal(open.json.round.id, whole.json.round.id);
  const extra = await start(cookie, { module: '901', extra: true });
  assert.equal(extra.status, 400, 'Zusatzfelder beim Start werden abgelehnt');
});

/**
 * Person und Runden mit fester Reihenfolge direkt in der Datenbank (ungemischte Optionen: richtig ist 0).
 * @param {string} userId
 */
function fixedRounds(userId) {
  const db = server.app.db;
  const now = new Date().toISOString();
  db.prepare(`INSERT INTO "user" (id, name, email, emailVerified, createdAt, updatedAt, isAnonymous)
    VALUES (?, '', ?, 0, ?, ?, 1)`).run(userId, `${userId}@anon.invalid`, now, now);
  const ids = new Map(activeQuestions(db, { number: '901', version: 2 }).map((q) => [questionNumber(q.prompt), q.id]));
  return {
    /** @param {number[]} numbers */
    make(numbers) {
      const id = randomUUID().replaceAll('-', '').slice(0, 22);
      db.prepare(`INSERT INTO practice_round (id, user_id, module_number, module_version, objective_number, created_at)
        VALUES (?, ?, '901', 2, NULL, ?)`).run(id, userId, now);
      numbers.forEach((n, position) => db.prepare(`INSERT INTO round_item (round_id, position, question_id, is_retry, option_order)
        VALUES (?, ?, ?, 0, '[0,1,2,3]')`).run(id, position, Number(ids.get(n))));
      return id;
    },
    /** @param {string} roundId @param {boolean[]} answers */
    play(roundId, answers) {
      return answers.map((right, position) => {
        const { status, body } = answerRound(db, { userId, roundId, position, choice: right ? 0 : 1, clientId: randomUUID() });
        assert.equal(status, 200, JSON.stringify(body));
        const result = /** @type {any} */ (body.result);
        return { n: questionNumber(result.prompt), before: result.stageBefore, after: result.stageAfter, repeats: result.repeatsLater };
      });
    },
  };
}

test('«Gemeistert» nicht über Abbrechen und neu Starten: zählt erst nach einer beendeten Runde', () => {
  const db = server.app.db;
  const rounds = fixedRounds('abandon-user');
  const a = rounds.make([1, 2, 3]);
  assert.deepEqual(rounds.play(a, [true]).map((e) => [e.before, e.after]), [[STAGE_NEW, STAGE_FAMILIAR]]);
  db.prepare('UPDATE practice_round SET abandoned_at = ? WHERE id = ?').run(new Date().toISOString(), a);
  // Gleich in einer neuen Runde wieder richtig: bleibt vertraut, die Zählung beginnt neu
  const b = rounds.make([1, 2, 3]);
  const inB = rounds.play(b, [true, true, true]);
  assert.deepEqual([inB[0].before, inB[0].after], [STAGE_FAMILIAR, STAGE_FAMILIAR]);
  // B ist beendet: in der nächsten Runde gemeistert
  const c = rounds.make([1]);
  assert.deepEqual(rounds.play(c, [true]).map((e) => [e.before, e.after]), [[STAGE_FAMILIAR, STAGE_MASTERED]]);
});

test('Wiederholung über die API: falsch an drittletzter Stelle kommt wieder, an vorletzter nicht', () => {
  const rounds = fixedRounds('retry-user');
  const third = rounds.play(rounds.make([1, 2, 3, 4]), [true, false, true, true]);
  assert.equal(third[1].repeats, true);
  const second = rounds.play(rounds.make([5, 6, 7, 8]), [true, true, false, true]);
  assert.equal(second[2].repeats, false);
});

test('Geänderte Optionen sind eine neue Frage: offene Runden bewerten weiter gegen das Gezeigte; Zurückgezogenes kommt nicht wieder', async () => {
  const db = server.app.db;
  const cookie = await guestCookie();
  const { round } = (await start(cookie, { module: '901', objective: 1 })).json;
  const shown = round.current;
  const n = questionNumber(shown.prompt);
  const changed = { ...QUESTIONS_901, questions: QUESTIONS_901.questions.map((q) => (q.key === `t${n}`
    ? { ...q, options: [q.options[1], q.options[0], q.options[2], q.options[3]], correct: 1 } : q)) };
  saveQuestions(db, { source: 'dev', reviewed: false, keyPrefix: 'test:901-2', data: changed });
  try {
    // Die gezeigte Fassung gilt: richtig bleibt «Richtige Antwort n»
    const res = await answer(cookie, round.id, 0, wrongChoice(shown.options));
    assert.equal(res.json.result.correct, false);
    assert.equal(res.json.result.options[res.json.result.correctChoice], `Richtige Antwort ${n}`);
    assert.equal(res.json.result.repeatsLater, false, 'die alte Fassung ist zurückgezogen: keine Wiederholung');
    // Genau dieser Schlüssel und seine zurückgezogenen Fassungen («…:t1#17»), nicht t10, t11 …
    const versions = db.prepare('SELECT id, retired_at FROM question WHERE source_key = ? OR source_key LIKE ? ORDER BY id')
      .all(`test:901-2:t${n}`, `test:901-2:t${n}#%`);
    assert.equal(versions.length, 2);
    assert.ok(versions[0].retired_at, 'alte Fassung zurückgezogen');
    assert.equal(versions[1].retired_at, null);
  } finally {
    saveQuestions(db, { source: 'dev', reviewed: false, keyPrefix: 'test:901-2', data: QUESTIONS_901 });
  }
});

test('Übersetzung: gleiche Frage, gleiche ID, Stand bleibt; andere richtige Option ist eine neue Frage', () => {
  const db = server.app.db;
  const original = { ...QUESTIONS_901.questions[0], key: 'uebersetzt' };
  /** @param {'de' | 'en'} language @param {Partial<typeof original>} change */
  const save = (language, change = {}) => saveQuestions(db, {
    source: 'dev', reviewed: false, keyPrefix: 'test-en:901-2', data: { ...QUESTIONS_901, language, questions: [{ ...original, ...change }] },
  });
  const row = () => db.prepare("SELECT id, language, prompt, options FROM question WHERE source_key = 'test-en:901-2:uebersetzt'").get();
  save('de');
  const before = row();
  const options = ['One', 'Two', 'Three', 'Four'];
  save('en', { prompt: 'Translated question?', options });
  assert.deepEqual({ ...row() }, { id: before?.id, language: 'en', prompt: 'Translated question?', options: JSON.stringify(options) });
  save('en', { options: ['One', 'Two', 'Three', 'Five'] });
  assert.notEqual(row()?.id, before?.id, 'gleiche Sprache, andere Optionen: neue Frage');
  const changed = row()?.id;
  save('de', { correct: (original.correct + 1) % 4 });
  assert.notEqual(row()?.id, changed, 'andere richtige Option: neue Frage');
  db.prepare("DELETE FROM question WHERE source_key LIKE 'test-en:%'").run();
});

test('Übernahme Gast → Konto bei gleicher Frage und gleicher Browser-Kennung: nichts geht verloren', () => {
  const db = server.app.db;
  const now = new Date().toISOString();
  const insertUser = db.prepare(`INSERT INTO "user" (id, name, email, emailVerified, createdAt, updatedAt, isAnonymous) VALUES (?, '', ?, 0, ?, ?, ?)`);
  insertUser.run('merge-practice-guest', 'merge-practice-guest@anon.invalid', now, now, 1);
  insertUser.run('merge-practice-user', 'merge.practice@stu.gbchur.ch', now, now, 0);
  const qid = activeQuestions(db, { number: '901', version: 2 })[0].id;
  const state = db.prepare('INSERT INTO question_state (user_id, question_id, stage, familiar_round, misses, updated_at) VALUES (?, ?, ?, ?, ?, ?)');
  state.run('merge-practice-user', qid, STAGE_FAMILIAR, 'konto-runde', 0, now);
  state.run('merge-practice-guest', qid, STAGE_NEW, null, 1, now);
  const roundRow = db.prepare(`INSERT INTO practice_round (id, user_id, module_number, module_version, created_at) VALUES (?, ?, '901', 2, ?)`);
  roundRow.run('merge-round-user-000001', 'merge-practice-user', now);
  roundRow.run('merge-round-guest-00001', 'merge-practice-guest', now);
  const item = db.prepare(`INSERT INTO round_item (round_id, position, question_id, is_retry, option_order) VALUES (?, 0, ?, 0, '[0,1,2,3]')`);
  item.run('merge-round-user-000001', qid);
  item.run('merge-round-guest-00001', qid);
  const answerRow = db.prepare(`INSERT INTO answer (user_id, client_id, round_id, position, question_id, chosen_option, correct, stage_before,
    stage_after, repeat_added, answered_at) VALUES (?, 'gleiche-kennung', ?, 0, ?, 0, 1, 0, 1, 0, ?)`);
  answerRow.run('merge-practice-user', 'merge-round-user-000001', qid, now);
  answerRow.run('merge-practice-guest', 'merge-round-guest-00001', qid, now);

  assert.equal(moveGuestData(db, 'merge-practice-guest', 'merge-practice-user'), true);
  const merged = db.prepare('SELECT stage, familiar_round, misses FROM question_state WHERE user_id = ? AND question_id = ?').get('merge-practice-user', qid);
  assert.deepEqual({ ...merged }, { stage: STAGE_FAMILIAR, familiar_round: 'konto-runde', misses: 1 }, 'höhere Stufe gilt, Fehler zählen zusammen');
  const answers = db.prepare("SELECT client_id FROM answer WHERE user_id = 'merge-practice-user' ORDER BY id").all().map((row) => String(row.client_id));
  assert.equal(answers.length, 2, 'beide Antworten sind beim Konto');
  assert.equal(answers[0], 'gleiche-kennung');
  assert.match(answers[1], /^gleiche-kennung:g\d+$/);
});

test('«I don\'t know»: zählt als falsch, zeigt Lösung und Erklärung, kommt am Rundenende wieder', async () => {
  const cookie = await guestCookie();
  const { round } = (await start(cookie)).json;
  const res = await request(server.port, 'POST', `/api/practice/rounds/${round.id}/answers`, {
    headers: jsonHeaders(cookie), body: JSON.stringify({ position: 0, choice: null, clientId: randomUUID() }),
  });
  assert.equal(res.status, 200, res.text);
  const { result } = res.json;
  assert.deepEqual([result.correct, result.dontKnow, result.chosen], [false, true, null]);
  assert.equal(result.options[result.correctChoice], `Richtige Antwort ${questionNumber(result.prompt)}`);
  assert.match(result.explanation, /^Erklärung zu Testfrage/);
  assert.equal(result.repeatsLater, true);
  const stored = server.app.db.prepare('SELECT chosen_option, correct FROM answer WHERE round_id = ? AND position = 0').get(round.id);
  assert.deepEqual({ ...stored }, { chosen_option: null, correct: 0 });
  // Fehlendes Feld ist kein «I don't know»
  const missing = await request(server.port, 'POST', `/api/practice/rounds/${round.id}/answers`, {
    headers: jsonHeaders(cookie), body: JSON.stringify({ position: 1, clientId: randomUUID() }),
  });
  assert.equal(missing.status, 400);
});

test('Auffrischung über die API: gemeisterte Fragen kommen nach 7 Tagen als «Review» wieder, ein Fehler stuft zurück', async () => {
  const db = server.app.db;
  const cookie = await guestCookie();
  for (let i = 0; i < 10; i++) {
    let { round } = (await start(cookie)).json;
    if (!round) break;
    while (round.current) round = (await answer(cookie, round.id, round.current.position, correctChoice(round.current.options))).json.round;
  }
  assert.deepEqual((await start(cookie)).json, { round: null, reason: 'all_mastered' });
  const userId = String(db.prepare('SELECT user_id FROM practice_round ORDER BY created_at DESC, rowid DESC LIMIT 1').get()?.user_id);
  const day = 24 * 60 * 60_000;
  // Drei Fragen vor 8 Tagen zuletzt beantwortet: nur sie sind fällig
  const due = db.prepare('SELECT question_id FROM question_state WHERE user_id = ? ORDER BY question_id LIMIT 3').all(userId).map((row) => Number(row.question_id));
  for (const [i, questionId] of due.entries()) {
    db.prepare('UPDATE question_state SET updated_at = ? WHERE user_id = ? AND question_id = ?')
      .run(new Date(Date.now() - (8 + i) * day).toISOString(), userId, questionId);
  }
  const review = (await start(cookie)).json.round;
  assert.equal(review.total, 3, 'alles gemeistert: die Runde besteht aus den fälligen Auffrischungen');
  assert.equal(review.current.isReview, true);
  const first = await answer(cookie, review.id, 0, wrongChoice(review.current.options));
  assert.deepEqual([first.json.result.stageBefore, first.json.result.stageAfter], [STAGE_MASTERED, STAGE_FAMILIAR]);
  let round = first.json.round;
  while (round.current) round = (await answer(cookie, round.id, round.current.position, correctChoice(round.current.options))).json.round;
  // Die richtig beantworteten sind wieder für 7 Tage nicht fällig; die falsche ist vertraut und kommt normal dran
  const next = (await start(cookie)).json.round;
  assert.equal(next.total, 1);
  assert.equal(next.current.isReview, false);
});

test('Auffrischung neben Neuem: höchstens 2 gemeisterte Fragen pro Runde', async () => {
  const db = server.app.db;
  const cookie = await guestCookie();
  // Runde 1 und 2 ganz richtig: 10 vertraut, dann davon bis zu 6 gemeistert
  for (let i = 0; i < 2; i++) {
    let { round } = (await start(cookie)).json;
    while (round.current) round = (await answer(cookie, round.id, round.current.position, correctChoice(round.current.options))).json.round;
  }
  const userId = String(db.prepare('SELECT user_id FROM practice_round ORDER BY created_at DESC, rowid DESC LIMIT 1').get()?.user_id);
  const mastered = Number(db.prepare('SELECT count(*) AS n FROM question_state WHERE user_id = ? AND stage = 2').get(userId)?.n);
  assert.ok(mastered >= 3, `mindestens 3 gemeistert (${mastered})`);
  db.prepare('UPDATE question_state SET updated_at = ? WHERE user_id = ? AND stage = 2').run(new Date(Date.now() - 9 * 24 * 60 * 60_000).toISOString(), userId);
  const round = (await start(cookie)).json.round;
  const reviews = db.prepare('SELECT count(*) AS n FROM round_item WHERE round_id = ? AND is_review = 1').get(round.id);
  assert.equal(Number(reviews?.n), 2);
  assert.ok(round.total <= 10);
});

test('Modul-Antwort nennt die Zahl der Übungsfragen pro Handlungsziel (ohne Inhalte)', async () => {
  const res = await request(server.port, 'GET', '/api/modules/901');
  assert.deepEqual(res.json.practice, { total: 12, byObjective: { 1: 4, 2: 4, 3: 4 } });
  const noQuestions = await request(server.port, 'GET', '/api/modules/904');
  assert.deepEqual(noQuestions.json.practice, { total: 0, byObjective: {} });
  assert.equal((await request(server.port, 'GET', '/api/modules/902')).json.practice, null);
});
