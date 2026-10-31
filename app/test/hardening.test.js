// Härtung (Schritt 12), kleine Bausteine: Bereinigung von Fragetexten (QuestionSchema), strenger
// STUDYMATE_MODE, Migration 8 (Indizes für Jobs), Aufräumen alter Jobs (cleanupJobs, auch beim
// Start), DOCX-Leser ohne quadratische Laufzeit und abgeschaltete Endpunkte von Better Auth.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { startServer } from '../server.js';
import { readConfig } from '../server/config.js';
import { migrate, openDatabase } from '../server/db.js';
import { JOB_RETENTION_DAYS, cleanupJobs } from '../server/guests.js';
import { MIGRATIONS } from '../server/migrations.js';
import { saveModule } from '../server/modules/store.js';
import { QuestionSchema, saveQuestions } from '../server/practice/questions.js';
import { ReadError, docxText } from '../server/sheets/read.js';
import { MODULE_901 } from './fixtures/module-901.js';
import { QUESTIONS_901 } from './fixtures/questions-901.js';
import { until } from './helpers/ai-fakes.js';
import { authClient } from './helpers/auth-client.js';
import { docxBytes } from './helpers/sheet-files.js';
import { TEST_SECRET, cookiesFrom, request, startTestServer } from './helpers/test-server.js';

const scratch = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'studymate-hardening-'));
after(() => fs.rmSync(scratch, { recursive: true, force: true }));

/** @param {number} code */
const char = (code) => String.fromCodePoint(code);
/** Gültige Frage als Ausgangspunkt */
const VALID = { objective: 1, prompt: 'Was ist DHCP?', options: ['Ein Dienst', 'Ein Kabel', 'Ein Protokoll für Mails', 'Eine Farbe'], correct: 0,
  explanation: 'DHCP vergibt Adressen.', hint: 'Denk an Adressen.' };

// ---------- QuestionSchema ----------

test('QuestionSchema: entfernt Steuer-, Bidi- und unsichtbare Zeichen aus Frage, Optionen, Erklärung und Tipp; behält Zeilenumbruch und Tab; kürzt Leerraum', () => {
  const dirty = (/** @type {string} */ text) => `  ${char(0x202e)}${text}${char(0x200b)}${char(27)}[0m${char(0xfeff)}${char(0x2066)} `;
  const parsed = QuestionSchema.parse({
    ...VALID,
    prompt: dirty(`Was ist${char(10)}DHCP?${char(9)}(kurz)`),
    options: VALID.options.map(dirty),
    explanation: dirty(`DHCP${char(0)} vergibt${char(0x85)} Adressen.`),
    hint: dirty('Denk an Adressen.'),
  });
  assert.equal(parsed.prompt, `Was ist${char(10)}DHCP?${char(9)}(kurz)[0m`);
  assert.deepEqual(parsed.options, VALID.options.map((option) => `${option}[0m`));
  assert.equal(parsed.explanation, 'DHCP vergibt Adressen.[0m');
  assert.equal(parsed.hint, 'Denk an Adressen.[0m');
});

test('QuestionSchema: Ein Feld, das nach dem Bereinigen leer ist, ist ungültig; zwei Optionen, die sich nur durch unsichtbare Zeichen unterscheiden, auch', () => {
  const invisible = `${char(0x200b)}${char(0x2060)}${char(0x202e)}${char(1)}  `;
  for (const field of ['prompt', 'explanation', 'hint']) {
    assert.equal(QuestionSchema.safeParse({ ...VALID, [field]: invisible }).success, false, field);
  }
  assert.equal(QuestionSchema.safeParse({ ...VALID, options: [invisible, ...VALID.options.slice(1)] }).success, false, 'leere Option');
  const lookalike = { ...VALID, options: ['Ein Dienst', `Ein${char(0x200b)} Dienst`, 'Ein Kabel', 'Eine Farbe'] };
  assert.equal(QuestionSchema.safeParse(lookalike).success, false, 'doppelte Option nach dem Bereinigen');
  assert.equal(QuestionSchema.parse({ ...VALID, hint: null }).hint, null);
  assert.equal(QuestionSchema.parse({ objective: 1, prompt: 'P', options: ['a', 'b', 'c', 'd'], correct: 1, explanation: 'E' }).hint, null);
});

test('QuestionSchema: kein Zeichen der Unicode-Klassen «Steuerzeichen» (ausser Zeilenumbruch und Tab) und «Bidi-Steuerung» bleibt stehen; CR wird zum Zeilenumbruch', () => {
  /** @type {number[]} */
  const codes = [];
  // Beide Klassen liegen ganz in der BMP
  for (let code = 0; code <= 0xffff; code++) {
    if (code >= 0xd800 && code <= 0xdfff) continue;
    const c = char(code);
    if ((/\p{Cc}/u.test(c) && code !== 9 && code !== 10) || /\p{Bidi_Control}/u.test(c)) codes.push(code);
  }
  assert.ok(codes.includes(13) && codes.includes(0x061c), 'CR und ARABIC LETTER MARK sind dabei');
  // Ein einzelnes CR (aus den Steuerzeichen) wird zu einem Zeilenumbruch, alles andere verschwindet
  const parsed = QuestionSchema.parse({ ...VALID, prompt: `A${codes.map(char).join('')}B` });
  assert.equal(parsed.prompt, `A${char(10)}B`);
  // Weitere unsichtbare Zeichen: weiches Trennzeichen, mongolischer Vokaltrenner
  assert.equal(QuestionSchema.parse({ ...VALID, prompt: `Sub${char(0xad)}netz${char(0x180e)}maske` }).prompt, 'Subnetzmaske');
});

test('QuestionSchema: Zeilenenden aus Windows (CRLF) und einzelne CR werden zu LF', () => {
  const [cr, lf] = [char(13), char(10)];
  const parsed = QuestionSchema.parse({ ...VALID, prompt: `Zeile 1${cr}${lf}Zeile 2${cr}Zeile 3${lf}Zeile 4${cr}${cr}${lf}Ende`, explanation: `Erklärung${cr}${lf}zweite Zeile` });
  assert.equal(parsed.prompt, `Zeile 1${lf}Zeile 2${lf}Zeile 3${lf}Zeile 4${lf}${lf}Ende`);
  assert.equal(parsed.explanation, `Erklärung${lf}zweite Zeile`);
  assert.equal(QuestionSchema.safeParse({ ...VALID, hint: `${cr}${lf}${cr}` }).success, false, 'nur Zeilenumbrüche: leer');
});

test('saveQuestions speichert die bereinigten Texte', () => {
  const db = openDatabase(':memory:');
  db.exec('CREATE TABLE "user" (id TEXT PRIMARY KEY)');
  migrate(db, MIGRATIONS);
  saveModule(db, MODULE_901, { sourceFile: 'module-901.js', sourceSha256: 'test' });
  const question = { ...QUESTIONS_901.questions[0], prompt: `${char(0x202e)}Testfrage${char(7)} sauber${char(0x200f)}` };
  saveQuestions(db, { source: 'dev', reviewed: false, keyPrefix: 'clean', data: { ...QUESTIONS_901, questions: [question] } });
  assert.equal(db.prepare("SELECT prompt FROM question WHERE source_key = 'clean:t1'").get()?.prompt, 'Testfrage sauber');
  db.close();
});

// ---------- Einstellungen ----------

test('readConfig: STUDYMATE_MODE nur leer, «development» oder «production»; Tippfehler brechen ab, statt still im Entwicklungsmodus zu laufen', () => {
  const base = { STUDYMATE_DB: path.join(scratch, 'config.db') };
  assert.equal(readConfig(base).mode, 'development');
  assert.equal(readConfig({ ...base, STUDYMATE_MODE: '' }).mode, 'development');
  assert.equal(readConfig({ ...base, STUDYMATE_MODE: 'development' }).mode, 'development');
  assert.equal(readConfig({ ...base, STUDYMATE_MODE: 'production' }).mode, 'production');
  for (const mode of ['Production', 'PRODUCTION', 'prod', ' production', 'production ', 'dev', 'test', '0']) {
    assert.throws(() => readConfig({ ...base, STUDYMATE_MODE: mode }), { message: `STUDYMATE_MODE ist «development» oder «production», nicht «${mode}».` }, mode);
  }
});

// ---------- Jobs: Migration 8 und Aufräumen ----------

test('Migration 8: Indizes job_target (kind, target_key, id) und job_requester (requested_by, kind, created_at); bestehende Jobs bleiben', () => {
  const db = openDatabase(':memory:');
  db.exec('CREATE TABLE "user" (id TEXT PRIMARY KEY)');
  const index8 = MIGRATIONS.findIndex((migration) => migration.version === 8);
  assert.ok(index8 > 0);
  migrate(db, MIGRATIONS.slice(0, index8));
  db.exec(`INSERT INTO "user" (id) VALUES ('p');
    INSERT INTO job (kind, target_key, status, requested_by, created_at, updated_at) VALUES ('sheet', 'sheet:x', 'done', 'p', 'a', 'a')`);
  assert.deepEqual(migrate(db, MIGRATIONS.slice(0, index8 + 1)), [8]);
  const columns = (/** @type {string} */ name) => db.prepare('SELECT name FROM pragma_index_info(?) ORDER BY seqno').all(name).map((row) => row.name);
  assert.deepEqual(columns('job_target'), ['kind', 'target_key', 'id']);
  assert.deepEqual(columns('job_requester'), ['requested_by', 'kind', 'created_at']);
  assert.equal(db.prepare('SELECT count(*) AS n FROM job').get()?.n, 1);
  // Die Abfragen nutzen die Indizes (neuester Job eines Ziels, Quote pro Person)
  const plan = (/** @type {string} */ sql, /** @type {Array<string>} */ ...params) => db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...params)
    .map((row) => String(row.detail)).join(' | ');
  assert.match(plan("SELECT * FROM job WHERE kind = ? AND target_key = ? ORDER BY id DESC LIMIT 1", 'sheet', 'sheet:x'), /job_target/);
  assert.match(plan('SELECT count(*) FROM job WHERE requested_by = ? AND kind = ? AND created_at > ?', 'p', 'sheet', 'a'), /job_requester/);
  db.close();
});

test(`cleanupJobs: fertige und gescheiterte Jobs älter als ${JOB_RETENTION_DAYS} Tage weg, wartende und laufende bleiben; das Kostenprotokoll bleibt ohne Job-Bezug`, () => {
  const db = openDatabase(':memory:');
  db.exec('CREATE TABLE "user" (id TEXT PRIMARY KEY)');
  migrate(db, MIGRATIONS);
  const now = new Date('2026-10-30T12:00:00.000Z');
  const ago = (/** @type {number} */ days, ms = 0) => new Date(now.getTime() - days * 24 * 60 * 60_000 - ms).toISOString();
  const insert = db.prepare('INSERT INTO job (kind, target_key, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?)');
  /** @type {Record<string, number>} */
  const ids = {};
  for (const [name, status, updated] of /** @type {const} */ ([
    ['alt-fertig', 'done', ago(31)], ['alt-gescheitert', 'failed', ago(30, 1)], ['genau-30-tage', 'done', ago(30)],
    ['neu-fertig', 'done', ago(2)], ['alt-wartend', 'queued', ago(90)], ['alt-laufend', 'running', ago(90)],
  ])) {
    ids[name] = Number(insert.run('generate', `mv:901:${name}`, status, ago(100), updated).lastInsertRowid);
  }
  db.prepare(`INSERT INTO generation (job_id, kind, target_key, model, effort, prompt_version, cost_usd_est, outcome, created_at)
    VALUES (?, 'generate', 'mv:901:alt-fertig', 'claude-opus-5-5', 'medium', 'exercises-1', 0.5, 'ok', ?)`).run(ids['alt-fertig'], ago(31));

  assert.equal(cleanupJobs(db, now), 2);
  const left = db.prepare('SELECT target_key FROM job ORDER BY id').all().map((row) => String(row.target_key).slice(7));
  assert.deepEqual(left, ['genau-30-tage', 'neu-fertig', 'alt-wartend', 'alt-laufend']);
  assert.deepEqual({ ...db.prepare('SELECT job_id, cost_usd_est FROM generation').get() }, { job_id: null, cost_usd_est: 0.5 });
  assert.equal(cleanupJobs(db, now), 0, 'zweimal: nichts mehr');
  db.close();
});

test('cleanupJobs läuft beim Start von StudyMate mit', async () => {
  const dbFile = path.join(scratch, 'jobs-start', 'studymate.db');
  const db = openDatabase(dbFile);
  db.exec('CREATE TABLE "user" (id TEXT PRIMARY KEY)');
  migrate(db, MIGRATIONS);
  const old = new Date(Date.now() - (JOB_RETENTION_DAYS + 5) * 24 * 60 * 60_000).toISOString();
  db.prepare("INSERT INTO job (kind, target_key, status, created_at, updated_at) VALUES ('generate', 'mv:901:alt', 'done', ?, ?)").run(old, old);
  db.close();
  const config = readConfig({ STUDYMATE_PORT: '0', STUDYMATE_DB: dbFile, BETTER_AUTH_SECRET: TEST_SECRET, STUDYMATE_CATALOG: path.join(scratch, 'kein-katalog.json') });
  const originalWarn = console.warn;
  console.warn = () => {};
  /** @type {Awaited<ReturnType<typeof startServer>> | undefined} */
  let app;
  try {
    app = await startServer(config, { ai: null, mailer: { delivery: 'terminal', sendSignInLink: async () => {} } });
  } finally {
    console.warn = originalWarn;
  }
  try {
    assert.equal(app.db.prepare('SELECT count(*) AS n FROM job').get()?.n, 0);
  } finally {
    const running = app;
    await new Promise((resolve) => running.server.close(() => resolve(undefined)));
    await until(() => !running.db.isOpen, 5_000);
  }
});

// ---------- DOCX ----------

test('DOCX-Leser: 40 KB «<w:t » (ohne schliessende Klammer) dauern weit unter einer Sekunde; normale Absätze werden weiter gelesen', () => {
  for (const body of ['<w:t '.repeat(8_192), `<w:t xml:space="preserve" ${'a'.repeat(40_000)}`, '<w:t>'.repeat(8_192), '<w:t a="'.repeat(5_000)]) {
    const docx = docxBytes('', { body, document: { deflate: true } });
    const started = performance.now();
    try {
      docxText(docx);
    } catch (error) {
      assert.ok(error instanceof ReadError, String(error));
    }
    const ms = performance.now() - started;
    assert.ok(ms < 250, `${body.slice(0, 12)}…: ${ms.toFixed(0)} ms`);
  }
  const normal = '<w:p><w:r><w:t xml:space="preserve">Erster </w:t><w:t>Absatz</w:t></w:r></w:p><w:p><w:r><w:t>Zweiter</w:t><w:tab/><w:t>mit Tab</w:t></w:r></w:p>';
  assert.equal(docxText(docxBytes('', { body: normal })), `Erster Absatz\nZweiter\tmit Tab\n`);
});

// ---------- Better Auth: abgeschaltete Endpunkte ----------

/** @type {Awaited<ReturnType<typeof startTestServer>>} */
let server;
before(async () => {
  server = await startTestServer();
});
after(() => server?.stop());

test('Better Auth: ungenutzte Endpunkte sind abgeschaltet (404) und ändern nichts; die genutzten laufen weiter', async () => {
  const client = authClient(() => server);
  const db = server.app.db;
  // Konto und Gast als Angreifer mit gültigem Cookie
  assert.equal((await client.requestLink('alex.angriff@stu.gbchur.ch')).status, 200, 'sign-in/magic-link');
  const verified = await client.verify(client.lastToken());
  assert.equal(verified.status, 302, 'magic-link/verify');
  const account = cookiesFrom(verified.headers);
  const anonymous = await request(server.port, 'POST', '/api/auth/sign-in/anonymous', { headers: client.sameOrigin(), body: '{}' });
  assert.equal(anonymous.status, 200, 'sign-in/anonymous');
  const guest = cookiesFrom(anonymous.headers);
  const users = () => db.prepare('SELECT id, name, email, image, emailVerified, updatedAt FROM "user" ORDER BY id').all().map((row) => ({ ...row }));
  const sessions = () => db.prepare('SELECT token, expiresAt FROM session ORDER BY token').all().map((row) => ({ ...row }));
  const before = { users: users(), sessions: sessions(), accounts: db.prepare('SELECT count(*) AS n FROM account').get()?.n };

  /** @type {Array<[string, string, Record<string, unknown> | null]>} */
  const disabled = [
    ['GET', '/get-session', null], ['GET', '/list-sessions', null], ['POST', '/update-user', { name: 'Hacker', image: 'https://evil.example/x.png' }],
    ['POST', '/update-session', { expiresAt: '2099-01-01' }], ['POST', '/change-email', { newEmail: 'neu@stu.gbchur.ch' }],
    ['POST', '/change-password', { currentPassword: 'a', newPassword: 'bbbbbbbbbb' }], ['POST', '/set-password', { newPassword: 'bbbbbbbbbb' }],
    ['POST', '/delete-user', {}], ['GET', '/delete-user/callback?token=x', null], ['GET', '/list-accounts', null], ['GET', '/account-info', null],
    ['POST', '/revoke-session', { token: 'x' }], ['POST', '/revoke-sessions', {}], ['POST', '/revoke-other-sessions', {}],
    ['POST', '/link-social', { provider: 'google' }], ['POST', '/unlink-account', { providerId: 'google' }],
    ['POST', '/get-access-token', { providerId: 'google' }], ['POST', '/refresh-token', { providerId: 'google' }],
    ['POST', '/sign-in/social', { provider: 'google' }], ['POST', '/sign-in/email', { email: 'alex.angriff@stu.gbchur.ch', password: 'bbbbbbbbbb' }],
    ['POST', '/sign-up/email', { email: 'neu.konto@stu.gbchur.ch', password: 'bbbbbbbbbb', name: 'x' }], ['GET', '/callback/google?code=x&state=y', null],
    ['POST', '/request-password-reset', { email: 'alex.angriff@stu.gbchur.ch' }], ['POST', '/reset-password', { newPassword: 'bbbbbbbbbb', token: 'x' }],
    ['GET', '/reset-password/x?callbackURL=/', null], ['GET', '/verify-email?token=x', null], ['POST', '/send-verification-email', { email: 'alex.angriff@stu.gbchur.ch' }],
    ['GET', '/ok', null],
    // Ganze Gruppen: auch weitere Pfade darunter
    ['GET', '/callback/github', null], ['POST', '/callback/google', {}], ['GET', '/reset-password/abc/def', null], ['POST', '/delete-user/x', {}],
    ['GET', '/verify-email/x', null],
  ];
  // Schreibweisen, die ein Router anders auflösen könnte als die Liste
  const variants = [['POST', '/update-user/', { name: 'Hacker' }], ['POST', '/UPDATE-USER', { name: 'Hacker' }],
    ['POST', '/update%2Duser', { name: 'Hacker' }], ['POST', '//update-user', { name: 'Hacker' }], ['POST', '/./update-user', { name: 'Hacker' }],
    ['POST', '/sign-in/../update-user', { name: 'Hacker' }]];
  /** @type {string[]} */
  const reachable = [];
  for (const cookie of [account, guest]) {
    for (const [method, route, body] of [...disabled, ...variants]) {
      const res = await request(server.port, String(method), `/api/auth${route}`, {
        headers: method === 'GET' ? { Cookie: cookie } : client.sameOrigin(cookie), ...(body ? { body: JSON.stringify(body) } : {}),
      });
      if (res.status !== 404) reachable.push(`${cookie === account ? 'Konto' : 'Gast'} ${method} ${route} → ${res.status}`);
    }
  }
  assert.deepEqual({ users: users(), sessions: sessions(), accounts: db.prepare('SELECT count(*) AS n FROM account').get()?.n }, before, 'nichts geändert');

  // Weiter offen: delete-anonymous-user (nur Gäste) und sign-out
  assert.deepEqual((await client.session(guest)).user, { isGuest: true, email: null });
  const leave = await request(server.port, 'POST', '/api/auth/delete-anonymous-user', { headers: client.sameOrigin(guest), body: '{}' });
  assert.equal(leave.status, 200, leave.text);
  const signOut = await request(server.port, 'POST', '/api/auth/sign-out', { headers: client.sameOrigin(account), body: '{}' });
  assert.equal(signOut.status, 200, signOut.text);
  assert.equal((await client.session(account)).user, null);
  // Zum Schluss (alles andere ist geprüft): Kein abgeschalteter Endpunkt ist erreichbar
  assert.deepEqual(reachable, [], 'erreichbar trotz disabledPaths');
});
