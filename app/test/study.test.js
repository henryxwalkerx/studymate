// Feste Inhalte (schriftliche Aufgaben, Begriffe): Speichern, Lesen, API; Modulfragen per KI aus.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { ContentSchema, saveContent } from '../server/study/content.js';
import { readConfig } from '../server/config.js';
import { CONTENT_901 } from './fixtures/content-901.js';
import { request, startTestServer } from './helpers/test-server.js';

/** @type {Awaited<ReturnType<typeof startTestServer>>} */
let app;
let aiCalls = 0;
before(async () => {
  app = await startTestServer({
    startJobs: false,
    ai: { generate: async () => { aiCalls++; throw new Error('darf nie laufen'); } },
    aiSettings: { mbkConsent: true, dailyBudgetUsd: 10, moduleExercises: false },
  });
});
after(() => app.stop());

test('Ohne Inhalte: leere Listen, Zahlen 0', async () => {
  const study = await request(app.port, 'GET', '/api/modules/901/study');
  assert.deepEqual([study.status, study.json.state, study.json.written, study.json.terms], [200, 'ready', [], []]);
  assert.deepEqual((await request(app.port, 'GET', '/api/modules/901')).json.study, { written: 0, terms: 0 });
});

test('Speichern ersetzt, sortiert nach Ziel und Alphabet; für alle lesbar', async () => {
  saveContent(app.app.db, CONTENT_901);
  assert.deepEqual(saveContent(app.app.db, CONTENT_901), { written: 2, terms: 3 });
  const { json } = await request(app.port, 'GET', '/api/modules/901/study');
  assert.deepEqual(json.written.map((/** @type {{ key: string }} */ task) => task.key), ['s1a', 's2a']);
  assert.deepEqual(json.written[0].keyPoints, ['Punkt A', 'Punkt B']);
  assert.deepEqual(json.terms.map((/** @type {{ key: string }} */ item) => item.key), ['aerger', 'dienst', 'zeitdienst']);
  assert.equal(json.terms[2].abbreviation, 'ZTP');
  assert.deepEqual((await request(app.port, 'GET', '/api/modules/901')).json.study, { written: 2, terms: 3 });
});

test('Unbekannte Module liefern keine Inhalte; nur GET und HEAD', async () => {
  const unknown = await request(app.port, 'GET', '/api/modules/999/study');
  assert.deepEqual([unknown.status, unknown.json.state, unknown.json.written], [200, 'unknown', []]);
  assert.equal((await request(app.port, 'DELETE', '/api/modules/901/study', { headers: { Origin: app.origin } })).status, 405);
});

test('Falsche Inhalte werden abgelehnt, der alte Stand bleibt', () => {
  const [task] = CONTENT_901.written;
  assert.throws(() => saveContent(app.app.db, { ...CONTENT_901, written: [{ ...task, objective: 99 }] }), /Handlungsziel fehlt/);
  assert.throws(() => saveContent(app.app.db, { ...CONTENT_901, version: 7 }), /nicht importiert/);
  assert.equal(ContentSchema.safeParse({ ...CONTENT_901, written: [task, task] }).success, false, 'Schlüssel doppelt');
  assert.equal(ContentSchema.safeParse({ ...CONTENT_901, written: [{ ...task, keyPoints: ['nur einer'] }] }).success, false);
  assert.equal(ContentSchema.safeParse({ ...CONTENT_901, terms: [{ ...CONTENT_901.terms[0], extra: 1 }] }).success, false);
  assert.equal(Number(app.app.db.prepare('SELECT count(*) AS n FROM written_task').get()?.n), 2);
});

test('Modulfragen per KI sind im Standard aus: kein Zustand, kein Start, kein Aufruf; Blätter gehen weiter', async () => {
  assert.equal(readConfig({}).aiModuleExercises, false);
  assert.equal(readConfig({ STUDYMATE_AI_MODULE_EXERCISES: '1' }).aiModuleExercises, true);
  const headers = { Origin: app.origin, 'Content-Type': 'application/json' };
  const signUp = await request(app.port, 'POST', '/api/auth/sign-up/email', {
    headers, body: JSON.stringify({ email: 'study@example.com', password: 'ein-langes-testpasswort', name: 'study' }),
  });
  assert.equal(signUp.status, 200);
  const cookie = (signUp.headers['set-cookie'] ?? []).map((value) => value.split(';')[0]).join('; ');
  const lookup = await request(app.port, 'GET', '/api/modules/901', { headers: { Cookie: cookie } });
  assert.equal(lookup.json.exercises, null);
  const start = await request(app.port, 'POST', '/api/modules/901/exercises', { headers: { ...headers, Cookie: cookie }, body: '{}' });
  assert.deepEqual([start.status, start.json.error], [409, 'not_offered']);
  // Ein Auftrag aus der Zeit davor endet, ohne die KI zu rufen
  const now = new Date().toISOString();
  app.app.db.prepare("INSERT INTO job (kind, target_key, status, created_at, updated_at) VALUES ('generate', 'mv:901:2', 'queued', ?, ?)").run(now, now);
  app.app.jobs.kick();
  await app.app.jobs.drain();
  const job = app.app.db.prepare("SELECT status, error FROM job WHERE target_key = 'mv:901:2'").get();
  assert.deepEqual([job?.status, job?.error, aiCalls], ['failed', 'ai_unavailable', 0]);
  assert.deepEqual((await request(app.port, 'GET', '/api/session')).json.features, { exercises: false, sheets: true });
});
