// KI-Aufgaben und «Report a problem» über die echte HTTP-Schnittstelle, mit einem KI-Ersatz
// (aufgezeichnete, synthetische Antworten; nie ein echter Aufruf): Zustand im Modul, Start nur
// mit Konto, ein Job auch bei gleichzeitigen Starts, ehrliche Zustände ohne KI, «Try again»,
// Tagesbudget, Quoten pro Person und pro Modul, Teilergebnisse sofort übbar, Gäste üben
// KI-Fragen, Meldungen (Prüfung, fremde Runden, Upsert, Übernahme vom Gast, Löschen mit dem Gast).
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { moveGuestData } from '../server/guests.js';
import { saveModule } from '../server/modules/store.js';
import { EXERCISE_STARTS_PER_DAY, EXERCISE_STARTS_PER_TARGET } from '../server/api.js';
import { MIN_DAILY_BUDGET_USD, nextBudgetDay } from '../server/ai/exercises.js';
import { readConfig } from '../server/config.js';
import { startServer } from '../server.js';
import { MODULE_901 } from './fixtures/module-901.js';
import { aiError, aiQuestions, callResult, deferred, fakeAi, until } from './helpers/ai-fakes.js';
import { authClient } from './helpers/auth-client.js';
import { TEST_SECRET, cookiesFrom, request, startTestServer } from './helpers/test-server.js';

/** @type {Awaited<ReturnType<typeof startTestServer>>} */
let server;
/** @type {string} */
let catalogDir;

/** Modulnummer aus dem Systemtext eines Aufrufs */
const moduleOf = (/** @type {{ system: string }} */ call) => /Module M(\d{3})/.exec(call.system)?.[1] ?? '';

/**
 * Verhalten der KI pro Modul (sonst acht gültige Fragen pro Ziel)
 * @type {Map<string, (call: import('./helpers/ai-fakes.js').FakeCall) => unknown>}
 */
const behaviour = new Map();
const fake = fakeAi((call) => {
  const respond = behaviour.get(moduleOf(call));
  return respond ? respond(call) : callResult({ questions: aiQuestions(call.objective) });
});
/** @param {string} number */
const callsFor = (number) => fake.calls.filter((call) => moduleOf(call) === number).map((call) => call.objective);

// Eigene Testmodule 910–929 (gleicher Aufbau wie 901, Version 2), damit jeder Test sein eigenes hat
const NUMBERS = Array.from({ length: 20 }, (_, i) => String(910 + i));

before(async () => {
  catalogDir = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'studymate-catalog-'));
  const fixture = JSON.parse(fs.readFileSync(path.join(import.meta.dirname, 'fixtures', 'catalog.json'), 'utf8'));
  fixture.modules.push(...NUMBERS.map((number) => ({ number, version: 2, title: `Testmodul ${number}`, pilot: true })));
  fs.writeFileSync(path.join(catalogDir, 'catalog.json'), JSON.stringify(fixture));
  server = await startTestServer({
    catalogFile: path.join(catalogDir, 'catalog.json'), ai: fake.ai, aiSettings: { mbkConsent: true }, startJobs: false,
  });
  for (const number of NUMBERS) {
    saveModule(server.app.db, { ...MODULE_901, number, title: `Testmodul ${number}` }, { sourceFile: `module-${number}.js`, sourceSha256: 'test' });
  }
});

after(async () => {
  await server.stop();
  fs.rmSync(catalogDir, { recursive: true, force: true });
});

const { requestLink, lastToken, verify, session } = authClient(() => server);

/** @param {string} [cookie] */
const jsonHeaders = (cookie) => ({ 'Content-Type': 'application/json', Origin: server.origin, ...(cookie ? { Cookie: cookie } : {}) });

/**
 * Person hinter einem Session-Cookie (aus der Datenbank).
 * @param {string} cookie
 */
function userIdOf(cookie) {
  const pair = cookie.split('; ').find((part) => part.startsWith('better-auth.session_token='));
  const token = decodeURIComponent(pair?.split('=')[1] ?? '').split('.')[0];
  return String(server.app.db.prepare('SELECT "userId" FROM session WHERE token = ?').get(token)?.userId);
}

async function guestCookie() {
  const res = await request(server.port, 'POST', '/api/auth/sign-in/anonymous', { headers: jsonHeaders(), body: '{}' });
  assert.equal(res.status, 200, res.text);
  return cookiesFrom(res.headers);
}

/** @param {string} email @param {string} [cookie] Gast, der sich anmeldet */
async function accountCookie(email, cookie) {
  assert.equal((await requestLink(email, cookie)).status, 200);
  const verified = await verify(lastToken(), cookie);
  assert.equal(verified.status, 302, verified.text);
  return cookiesFrom(verified.headers, cookie);
}

/** @param {string} number @param {string} [cookie] */
const startExercises = (number, cookie) => request(server.port, 'POST', `/api/modules/${number}/exercises`, { headers: jsonHeaders(cookie), body: '{}' });

/** @param {string} number @param {string} [cookie] */
const lookup = async (number, cookie) => {
  const res = await request(server.port, 'GET', `/api/modules/${number}`, { headers: cookie ? { Cookie: cookie } : {} });
  assert.equal(res.status, 200, res.text);
  return res.json;
};

/** @param {string} number */
const jobsFor = (number) => server.app.db.prepare('SELECT * FROM job WHERE target_key = ? ORDER BY id').all(`mv:${number}:2`);

/** @param {string} number @param {number} objective */
const aiQuestionIds = (number, objective) => server.app.db.prepare(`
  SELECT id FROM question WHERE source = 'ai' AND module_number = ? AND objective_number = ? AND retired_at IS NULL ORDER BY id
`).all(number, objective).map((row) => Number(row.id));

/**
 * Ändert die KI-Einstellungen des laufenden Servers für die Dauer von fn.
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

/** @param {string} cookie @param {string} number */
async function roundWithAnswer(cookie, number) {
  const started = await request(server.port, 'POST', '/api/practice/rounds', { headers: jsonHeaders(cookie), body: JSON.stringify({ module: number }) });
  assert.equal(started.status, 201, started.text);
  const round = started.json.round;
  const answered = await request(server.port, 'POST', `/api/practice/rounds/${round.id}/answers`, {
    headers: jsonHeaders(cookie), body: JSON.stringify({ position: 0, choice: 0, clientId: randomUUID() }),
  });
  assert.equal(answered.status, 200, answered.text);
  return round;
}

/** @param {string} cookie @param {string} roundId @param {unknown} body @param {Record<string, string>} [headers] */
const report = (cookie, roundId, body, headers = jsonHeaders(cookie)) => request(server.port, 'POST', `/api/practice/rounds/${roundId}/report`, {
  headers, body: typeof body === 'string' ? body : JSON.stringify(body),
});

test('Sitzung: features.exercises und features.sheets nur mit KI, ohne Notschalter und mit Zustimmung', async () => {
  assert.deepEqual((await session('')).features, { exercises: true, sheets: true });
  await withSettings({ ai: null }, async () => assert.deepEqual((await session('')).features, { exercises: false, sheets: false }));
  await withSettings({ off: true }, async () => assert.deepEqual((await session('')).features, { exercises: false, sheets: false }));
  await withSettings({ mbkConsent: false }, async () => assert.deepEqual((await session('')).features, { exercises: false, sheets: false }));
  await withSettings({ dailyBudgetUsd: 0 }, async () => assert.deepEqual((await session('')).features, { exercises: false, sheets: false }));
  await withSettings({ dailyBudgetUsd: MIN_DAILY_BUDGET_USD - 0.01 }, async () => assert.deepEqual((await session('')).features, { exercises: false, sheets: false }));
  await withSettings({ dailyBudgetUsd: MIN_DAILY_BUDGET_USD }, async () => assert.deepEqual((await session('')).features, { exercises: true, sheets: true }));
  // Der Testserver ohne Angaben hat keine KI und keine Zustimmung
  const plain = await startTestServer();
  try {
    const res = await request(plain.port, 'GET', '/api/session');
    assert.deepEqual(res.json.features, { exercises: false, sheets: false });
    assert.equal(plain.app.aiSettings.ai, null);
    assert.equal(plain.app.aiSettings.mbkConsent, false);
    assert.equal((await request(plain.port, 'GET', '/api/modules/901')).json.exercises.state, 'not_set_up');
  } finally {
    await plain.stop();
  }
});

test('Server ohne KI-Ersatz: Key, Zustimmung und Budget aus der Umgebung richten die KI ein (ohne einen Aufruf)', async () => {
  const dir = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'studymate-ai-env-'));
  const config = readConfig({
    STUDYMATE_PORT: '0',
    STUDYMATE_DB: path.join(dir, 'test.db'),
    BETTER_AUTH_SECRET: TEST_SECRET,
    STUDYMATE_CATALOG: path.join(catalogDir, 'catalog.json'),
    ANTHROPIC_API_KEY: 'sk-ant-test-only-never-sent',
    STUDYMATE_MBK_AI_CONSENT: 'yes',
    STUDYMATE_AI_DAILY_BUDGET_USD: '2.5',
  });
  // Ohne startJobs und ohne POST läuft nie ein Job: keine Anfrage an die API
  const app = await startServer(config, { startJobs: false, mailer: { delivery: 'terminal', sendSignInLink: async () => {}, sendPasswordResetLink: async () => {} } });
  try {
    assert.equal(typeof app.aiSettings.ai?.generate, 'function');
    assert.deepEqual([app.aiSettings.off, app.aiSettings.mbkConsent, app.aiSettings.dailyBudgetUsd], [false, true, 2.5]);
    const address = app.server.address();
    const res = await request(typeof address === 'object' && address ? address.port : 0, 'GET', '/api/session');
    // Ohne STUDYMATE_AI_MODULE_EXERCISES=1 liest die KI nur Arbeitsblätter
    assert.deepEqual(res.json.features, { exercises: false, sheets: true });
    assert.equal(Number(app.db.prepare('SELECT count(*) AS n FROM job').get()?.n), 0);
  } finally {
    await new Promise((resolve) => {
      app.server.closeAllConnections();
      app.server.close(resolve);
    });
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Modul-Antwort: exercises nur für vorbereitete Module, mit echten Zahlen', async () => {
  assert.deepEqual((await lookup('910')).exercises, { state: 'none', objectivesDone: 0, objectivesTotal: 3, written: 0, error: null, retryAt: null });
  for (const number of ['902', '903', '999']) assert.equal((await lookup(number)).exercises, null, number);
});

test('Start: ohne Session 401, Gast 403 ohne Job, nicht vorbereitetes Modul 404, nur POST mit JSON', async () => {
  assert.equal((await startExercises('910')).status, 401);
  const guest = await guestCookie();
  const asGuest = await startExercises('910', guest);
  assert.equal(asGuest.status, 403);
  assert.equal(asGuest.json.error, 'account_required');
  assert.equal(jobsFor('910').length, 0);
  const account = await accountCookie('exercises.guards@stu.gbchur.ch');
  for (const number of ['902', '903', '999']) {
    const res = await startExercises(number, account);
    assert.equal(res.status, 404, number);
    assert.equal(res.json.error, 'module_not_ready');
  }
  assert.equal((await request(server.port, 'GET', '/api/modules/910/exercises', { headers: { Cookie: account } })).status, 405);
  const noJson = await request(server.port, 'POST', '/api/modules/910/exercises', { headers: { ...jsonHeaders(account), 'Content-Type': 'text/plain' }, body: '{}' });
  assert.equal(noJson.status, 415);
  const foreign = await request(server.port, 'POST', '/api/modules/910/exercises', { headers: { ...jsonHeaders(account), Origin: 'http://evil.example' }, body: '{}' });
  assert.equal(foreign.status, 403);
  assert.equal(jobsFor('910').length, 0);
  assert.equal(callsFor('910').length, 0);
});

test('Start mit Konto: 202 «queued», danach 24 Fragen und «done»; erneuter Start: 200 ohne neuen Job', async () => {
  const account = await accountCookie('exercises.start@stu.gbchur.ch');
  const res = await startExercises('911', account);
  assert.equal(res.status, 202, res.text);
  assert.deepEqual(res.json, { started: true, exercises: { state: 'queued', objectivesDone: 0, objectivesTotal: 3, written: 0, error: null, retryAt: null } });
  assert.equal(res.headers['cache-control'], 'no-store');
  await server.app.jobs.drain();
  const module = await lookup('911', account);
  assert.deepEqual(module.exercises, { state: 'done', objectivesDone: 3, objectivesTotal: 3, written: 24, error: null, retryAt: null });
  assert.deepEqual(module.practice, { total: 24, byObjective: { 1: 8, 2: 8, 3: 8 } });
  assert.deepEqual(callsFor('911'), [1, 2, 3]);
  const [job] = jobsFor('911');
  assert.deepEqual([job.status, job.requested_by], ['done', userIdOf(account)]);
  const again = await startExercises('911', account);
  assert.equal(again.status, 200);
  assert.equal(again.json.started, false);
  assert.equal(again.json.exercises.state, 'done');
  assert.equal(jobsFor('911').length, 1);
});

test('Zwei gleichzeitige Starts (zwei Konten) und Abfragen: ein einziger Job', async () => {
  const gate = deferred();
  behaviour.set('912', async (call) => {
    await gate.promise;
    return callResult({ questions: aiQuestions(call.objective) });
  });
  const a = await accountCookie('exercises.race.a@stu.gbchur.ch');
  const b = await accountCookie('exercises.race.b@stu.gbchur.ch');
  const [first, second] = await Promise.all([startExercises('912', a), startExercises('912', b)]);
  assert.deepEqual([first.status, second.status].sort(), [200, 202]);
  assert.deepEqual([first.json.started, second.json.started].sort(), [false, true]);
  assert.equal(jobsFor('912').length, 1);
  await until(() => callsFor('912').length === 1);
  const lookups = await Promise.all([lookup('912', a), lookup('912', b), lookup('912')]);
  assert.deepEqual(lookups.map((json) => json.exercises.state), ['running', 'running', 'running']);
  assert.equal(jobsFor('912').length, 1);
  gate.resolve();
  await server.app.jobs.drain();
  assert.deepEqual(callsFor('912'), [1, 2, 3], 'jedes Ziel genau einmal');
  assert.equal((await lookup('912')).exercises.state, 'done');
});

test('Ohne KI «not_set_up», Notschalter oder Budget 0 «off», ohne Zustimmung «needs_consent»: kein Job, kein KI-Aufruf', async () => {
  const account = await accountCookie('exercises.honest@stu.gbchur.ch');
  for (const [change, state] of /** @type {const} */ ([[{ ai: null }, 'not_set_up'], [{ off: true }, 'off'], [{ mbkConsent: false }, 'needs_consent'],
    [{ dailyBudgetUsd: 0 }, 'off']])) {
    await withSettings(change, async () => {
      assert.equal((await lookup('913', account)).exercises.state, state);
      const res = await startExercises('913', account);
      assert.equal(res.status, 200, `${state}: ${res.text}`);
      assert.deepEqual([res.json.started, res.json.exercises.state], [false, state]);
      await server.app.jobs.drain();
    });
  }
  assert.equal(jobsFor('913').length, 0);
  assert.equal(callsFor('913').length, 0);
  // Danach (mit KI und Zustimmung) geht es normal
  assert.equal((await lookup('913', account)).exercises.state, 'none');
});

test('Erzwungener Fehler → failed → «Try again» per POST schreibt nur die fehlenden Ziele', async () => {
  let refuse = true;
  behaviour.set('914', (call) => {
    if (call.objective === 2 && refuse) throw aiError('refusal');
    return callResult({ questions: aiQuestions(call.objective) });
  });
  const account = await accountCookie('exercises.retry@stu.gbchur.ch');
  assert.equal((await startExercises('914', account)).status, 202);
  await server.app.jobs.drain();
  assert.deepEqual((await lookup('914', account)).exercises, {
    state: 'failed', objectivesDone: 2, objectivesTotal: 3, written: 16, error: 'refusal', retryAt: null,
  });
  const kept = [aiQuestionIds('914', 1), aiQuestionIds('914', 3)];
  refuse = false;
  const retry = await startExercises('914', account);
  assert.equal(retry.status, 202, retry.text);
  assert.equal(retry.json.exercises.state, 'queued');
  await server.app.jobs.drain();
  assert.deepEqual(callsFor('914'), [1, 2, 3, 2]);
  assert.deepEqual([aiQuestionIds('914', 1), aiQuestionIds('914', 3)], kept, 'Fertiges bleibt unverändert');
  assert.equal(aiQuestionIds('914', 2).length, 8);
  assert.equal((await lookup('914')).exercises.state, 'done');
  assert.deepEqual(jobsFor('914').map((job) => job.status), ['failed', 'done']);
});

test('Tagesbudget erschöpft: «waiting» mit retryAt um die nächste Mitternacht in Zürich; erneuter Start ändert nichts', async () => {
  const account = await accountCookie('exercises.budget@stu.gbchur.ch');
  // Mindestbudget, davon heute schon so viel ausgegeben, dass keine Reserve mehr Platz hat
  server.app.db.prepare(`INSERT INTO generation (kind, target_key, model, effort, prompt_version, cost_usd_est, outcome, created_at)
    VALUES ('generate', 'mv:999:1', 'claude-opus-5-5', 'medium', 'exercises-1', ?, 'ok', ?)`).run(MIN_DAILY_BUDGET_USD - 0.5, new Date().toISOString());
  await withSettings({ dailyBudgetUsd: MIN_DAILY_BUDGET_USD }, async () => {
    assert.deepEqual((await session(account)).features, { exercises: true, sheets: true });
    const before = nextBudgetDay(new Date()).toISOString();
    assert.equal((await startExercises('915', account)).status, 202);
    await server.app.jobs.drain();
    const { exercises } = await lookup('915', account);
    assert.equal(exercises.state, 'waiting');
    assert.equal(exercises.error, 'budget');
    assert.ok([before, nextBudgetDay(new Date()).toISOString()].includes(exercises.retryAt), exercises.retryAt);
    const again = await startExercises('915', account);
    assert.deepEqual([again.status, again.json.started, again.json.exercises.state], [200, false, 'waiting']);
  });
  assert.equal(callsFor('915').length, 0);
  assert.equal(jobsFor('915').length, 1);
  assert.equal(jobsFor('915')[0].attempts, 0, 'Budgetpause ist kein Fehlversuch');
});

test(`Quoten: ${EXERCISE_STARTS_PER_TARGET} Starts pro Modul (alle Personen) und ${EXERCISE_STARTS_PER_DAY} pro Person in 24 Stunden → 429`, async () => {
  for (const number of ['916', '920', '921']) {
    behaviour.set(number, () => {
      throw aiError('refusal');
    });
  }
  const busy = await accountCookie('exercises.quota@stu.gbchur.ch');
  /** @param {string} number @param {string} cookie */
  const startAndRun = async (number, cookie) => {
    const res = await startExercises(number, cookie);
    assert.equal(res.status, 202, `${number}: ${res.text}`);
    await server.app.jobs.drain();
  };
  for (let i = 0; i < EXERCISE_STARTS_PER_TARGET; i++) await startAndRun('916', busy);
  const sameModule = await startExercises('916', busy);
  assert.deepEqual([sameModule.status, sameModule.json.error, sameModule.json.exercises?.state], [429, 'target_limit', 'failed']);
  assert.equal(jobsFor('916').length, EXERCISE_STARTS_PER_TARGET);

  for (let i = EXERCISE_STARTS_PER_TARGET; i < EXERCISE_STARTS_PER_DAY; i++) await startAndRun('920', busy);
  const limited = await startExercises('921', busy);
  assert.deepEqual([limited.status, limited.json.error, limited.json.exercises?.state], [429, 'quota', 'none']);
  assert.equal(jobsFor('921').length, 0);

  // Die Grenze pro Modul gilt für alle; die Quote pro Person nur für sie
  const other = await accountCookie('exercises.quota.other@stu.gbchur.ch');
  const otherSame = await startExercises('916', other);
  assert.deepEqual([otherSame.status, otherSame.json.error], [429, 'target_limit']);
  await startAndRun('921', other);

  // Ohne nutzbare KI gibt es keinen Start und deshalb auch keine 429
  await withSettings({ off: true }, async () => {
    const off = await startExercises('922', busy);
    assert.deepEqual([off.status, off.json.started, off.json.exercises.state], [200, false, 'off']);
  });

  // Starts von vor über 24 Stunden zählen nicht mehr
  server.app.db.prepare("UPDATE job SET created_at = ? WHERE requested_by = ? OR target_key = 'mv:916:2'")
    .run(new Date(Date.now() - 25 * 60 * 60_000).toISOString(), userIdOf(busy));
  await startAndRun('921', busy);
  await startAndRun('916', other);
});

test('Teilergebnisse sind sofort übbar (auch für Gäste), während der Job noch läuft', async () => {
  const gate = deferred();
  behaviour.set('917', async (call) => {
    if (call.objective > 1) await gate.promise;
    return callResult({ questions: aiQuestions(call.objective) });
  });
  const account = await accountCookie('exercises.partial@stu.gbchur.ch');
  assert.equal((await startExercises('917', account)).status, 202);
  await until(() => callsFor('917').length === 2);
  const module = await lookup('917', account);
  assert.deepEqual(module.exercises, { state: 'running', objectivesDone: 1, objectivesTotal: 3, written: 8, error: null, retryAt: null });
  assert.deepEqual(module.practice, { total: 8, byObjective: { 1: 8 } });
  for (const cookie of [account, await guestCookie()]) {
    const res = await request(server.port, 'POST', '/api/practice/rounds', { headers: jsonHeaders(cookie), body: JSON.stringify({ module: '917' }) });
    assert.equal(res.status, 201, res.text);
    assert.equal(res.json.round.total, 8);
    assert.equal(res.json.round.current.origin, 'ai');
    assert.equal(res.json.round.current.objective.number, 1);
  }
  gate.resolve();
  await server.app.jobs.drain();
  assert.equal((await lookup('917')).exercises.state, 'done');
});

test('Gast: kein Start (403), aber vorhandene KI-Fragen üben, beantworten und melden', async () => {
  const account = await accountCookie('exercises.for.guests@stu.gbchur.ch');
  assert.equal((await startExercises('918', account)).status, 202);
  await server.app.jobs.drain();
  const guest = await guestCookie();
  assert.equal((await startExercises('918', guest)).status, 403);
  assert.equal(jobsFor('918').length, 1);
  const round = await roundWithAnswer(guest, '918');
  assert.equal(round.current.origin, 'ai');
  const res = await report(guest, round.id, { position: 0, reason: 'unclear' });
  assert.equal(res.status, 200, res.text);
  assert.deepEqual(res.json, { ok: true });
});

test('Meldung: Body wird streng geprüft, nur mit Session, nur eigene Runden und beantwortete Positionen', async () => {
  const owner = await accountCookie('report.owner@stu.gbchur.ch');
  const stranger = await accountCookie('report.stranger@stu.gbchur.ch');
  const round = await roundWithAnswer(owner, '918');
  const before = Number(server.app.db.prepare('SELECT count(*) AS n FROM report').get()?.n);

  for (const body of [
    {}, { position: 0 }, { reason: 'unclear' }, { position: 0, reason: 'spam' }, { position: -1, reason: 'other' },
    { position: 1.5, reason: 'other' }, { position: '0', reason: 'other' }, { position: 0, reason: 'other', note: 'x' },
    { position: 10_001, reason: 'other' }, [], null,
  ]) {
    const res = await report(owner, round.id, body);
    assert.equal(res.status, 400, `${JSON.stringify(body)}: ${res.text}`);
    assert.equal(res.json.error, 'invalid_body');
  }
  assert.equal((await report(owner, round.id, '{kaputt')).json.error, 'invalid_json');
  assert.equal((await report(owner, round.id, { position: 0, reason: 'other' }, { ...jsonHeaders(owner), 'Content-Type': 'text/plain' })).status, 415);
  assert.equal((await report(owner, round.id, { position: 0, reason: 'other' }, { 'Content-Type': 'application/json', Cookie: owner })).status, 403, 'ohne Origin');
  assert.equal((await request(server.port, 'GET', `/api/practice/rounds/${round.id}/report`, { headers: { Cookie: owner } })).status, 405);
  assert.equal((await report('', round.id, { position: 0, reason: 'other' }, jsonHeaders())).status, 401);

  const foreign = await report(stranger, round.id, { position: 0, reason: 'wrong_answer' });
  assert.deepEqual([foreign.status, foreign.json.error], [404, 'round_not_found']);
  const unknown = await report(owner, 'AAAAAAAAAAAAAAAAAAAAAA', { position: 0, reason: 'wrong_answer' });
  assert.deepEqual([unknown.status, unknown.json.error], [404, 'round_not_found']);
  for (const position of [1, 9, 99]) {
    const res = await report(owner, round.id, { position, reason: 'wrong_answer' });
    assert.deepEqual([res.status, res.json.error], [404, 'not_answered'], `Position ${position}`);
  }
  assert.equal(Number(server.app.db.prepare('SELECT count(*) AS n FROM report').get()?.n), before, 'nichts gespeichert');
});

test('Meldung: eine pro Person und Frage; erneut melden ändert den Grund und öffnet sie wieder', async () => {
  const owner = await accountCookie('report.upsert@stu.gbchur.ch');
  const round = await roundWithAnswer(owner, '918');
  const ownerId = userIdOf(owner);
  const questionId = Number(server.app.db.prepare('SELECT question_id FROM answer WHERE round_id = ? AND position = 0').get(round.id)?.question_id);
  const rows = () => server.app.db.prepare('SELECT * FROM report WHERE user_id = ?').all(ownerId).map((row) => ({ ...row }));

  assert.equal((await report(owner, round.id, { position: 0, reason: 'wrong_answer' })).status, 200);
  assert.deepEqual(rows().map((row) => [row.question_id, row.reason, row.resolved_at]), [[questionId, 'wrong_answer', null]]);
  server.app.db.prepare("UPDATE report SET resolved_at = '2026-01-01T00:00:00.000Z', created_at = '2026-01-01T00:00:00.000Z' WHERE user_id = ?").run(ownerId);
  assert.equal((await report(owner, round.id, { position: 0, reason: 'unclear' })).status, 200);
  const [row] = rows();
  assert.equal(rows().length, 1);
  assert.deepEqual([row.question_id, row.reason, row.resolved_at], [questionId, 'unclear', null]);
  assert.notEqual(row.created_at, '2026-01-01T00:00:00.000Z');

  // Eine andere Person meldet dieselbe Frage: eigene Meldung
  const other = await accountCookie('report.upsert.other@stu.gbchur.ch');
  const otherRound = await roundWithAnswer(other, '918');
  const otherQuestion = Number(server.app.db.prepare('SELECT question_id FROM answer WHERE round_id = ? AND position = 0').get(otherRound.id)?.question_id);
  assert.equal((await report(other, otherRound.id, { position: 0, reason: 'other' })).status, 200);
  const otherId = userIdOf(other);
  assert.equal(Number(server.app.db.prepare('SELECT count(*) AS n FROM report WHERE question_id = ? AND user_id IN (?, ?)').get(otherQuestion, ownerId, otherId)?.n),
    otherQuestion === questionId ? 2 : 1);
  assert.deepEqual(server.app.db.prepare('SELECT reason FROM report WHERE user_id = ?').all(otherId).map((r) => r.reason), ['other']);
  assert.equal(rows().length, 1);
});

test('Gast meldet und meldet sich dann an: die Meldung gehört dem Konto', async () => {
  const guest = await guestCookie();
  const guestId = userIdOf(guest);
  const round = await roundWithAnswer(guest, '918');
  assert.equal((await report(guest, round.id, { position: 0, reason: 'other' })).status, 200);
  const account = await accountCookie('report.from.guest@stu.gbchur.ch', guest);
  const accountId = userIdOf(account);
  assert.notEqual(accountId, guestId);
  const moved = server.app.db.prepare('SELECT user_id, reason FROM report WHERE user_id IN (?, ?)').all(guestId, accountId).map((row) => ({ ...row }));
  assert.deepEqual(moved, [{ user_id: accountId, reason: 'other' }]);
  // Die übernommene Runde lässt sich weiter melden
  assert.equal((await report(account, round.id, { position: 0, reason: 'wrong_answer' })).status, 200);
});

test('Übernahme vom Gast: Hat das Konto dieselbe Frage schon gemeldet, bleibt seine Meldung', () => {
  const db = server.app.db;
  const now = new Date().toISOString();
  const insertUser = db.prepare(`INSERT INTO "user" (id, name, email, emailVerified, createdAt, updatedAt, isAnonymous) VALUES (?, '', ?, 0, ?, ?, ?)`);
  insertUser.run('report-merge-guest', 'report-merge-guest@anon.invalid', now, now, 1);
  insertUser.run('report-merge-user', 'report.merge@stu.gbchur.ch', now, now, 0);
  const [shared, onlyGuest] = aiQuestionIds('918', 1);
  const insert = db.prepare('INSERT INTO report (user_id, question_id, reason, created_at, resolved_at) VALUES (?, ?, ?, ?, ?)');
  insert.run('report-merge-user', shared, 'wrong_answer', '2026-10-01T00:00:00.000Z', null);
  insert.run('report-merge-guest', shared, 'unclear', '2026-10-02T00:00:00.000Z', null);
  insert.run('report-merge-guest', onlyGuest, 'other', '2026-10-03T00:00:00.000Z', '2026-10-04T00:00:00.000Z');
  assert.equal(moveGuestData(db, 'report-merge-guest', 'report-merge-user'), true);
  const rows = db.prepare('SELECT user_id, question_id, reason, created_at, resolved_at FROM report WHERE user_id IN (?, ?) ORDER BY question_id')
    .all('report-merge-guest', 'report-merge-user').map((row) => ({ ...row }));
  assert.deepEqual(rows, [
    { user_id: 'report-merge-user', question_id: shared, reason: 'wrong_answer', created_at: '2026-10-01T00:00:00.000Z', resolved_at: null },
    { user_id: 'report-merge-user', question_id: onlyGuest, reason: 'other', created_at: '2026-10-03T00:00:00.000Z', resolved_at: '2026-10-04T00:00:00.000Z' },
  ]);
});

test('Gast verlässt den Gastmodus: seine Meldungen verschwinden mit (Fremdschlüssel)', async () => {
  const guest = await guestCookie();
  const guestId = userIdOf(guest);
  const round = await roundWithAnswer(guest, '918');
  assert.equal((await report(guest, round.id, { position: 0, reason: 'unclear' })).status, 200);
  const count = () => Number(server.app.db.prepare('SELECT count(*) AS n FROM report WHERE user_id = ?').get(guestId)?.n);
  assert.equal(count(), 1);
  const left = await request(server.port, 'POST', '/api/auth/delete-anonymous-user', { headers: jsonHeaders(guest), body: '{}' });
  assert.equal(left.status, 200, left.text);
  assert.equal(count(), 0);
});

test('Konto gelöscht: seine Jobs verschwinden, das Protokoll bleibt ohne Job-Bezug', () => {
  const db = server.app.db;
  const now = new Date().toISOString();
  db.prepare(`INSERT INTO "user" (id, name, email, emailVerified, createdAt, updatedAt, isAnonymous) VALUES (?, '', ?, 0, ?, ?, 0)`)
    .run('job-owner-gone', 'job.owner.gone@stu.gbchur.ch', now, now);
  const { lastInsertRowid } = db.prepare(`INSERT INTO job (kind, target_key, status, requested_by, created_at, updated_at)
    VALUES ('generate', 'mv:919:2', 'failed', 'job-owner-gone', ?, ?)`).run(now, now);
  db.prepare(`INSERT INTO generation (job_id, kind, target_key, model, effort, prompt_version, cost_usd_est, outcome, created_at)
    VALUES (?, 'generate', 'mv:919:2', 'claude-opus-5-5', 'medium', 'exercises-1', 0.01, 'refusal', ?)`).run(lastInsertRowid, now);
  db.prepare('DELETE FROM "user" WHERE id = ?').run('job-owner-gone');
  assert.equal(jobsFor('919').length, 0);
  const logged = db.prepare("SELECT job_id, cost_usd_est FROM generation WHERE target_key = 'mv:919:2'").all().map((row) => ({ ...row }));
  assert.deepEqual(logged, [{ job_id: null, cost_usd_est: 0.01 }], 'die Kosten zählen weiter fürs Tagesbudget');
});
