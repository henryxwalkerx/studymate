// Module nachschlagen, «My modules» und Prüfungsdatum über die echte HTTP-Schnittstelle
// (synthetischer Katalog: 901 vorbereitet, 902 ohne Beschreibung, 903 ausserhalb des Pilots,
// 904 für die Reihenfolge von «My modules»).
import assert from 'node:assert/strict';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { moveGuestData } from '../server/guests.js';
import { saveModule } from '../server/modules/store.js';
import { examDateRange, isValidExamDate } from '../shared/exam-date.js';
import { MODULE_901 } from './fixtures/module-901.js';
import { captureConsole } from './helpers/auth-client.js';
import { cookiesFrom, request, startTestServer } from './helpers/test-server.js';

/** @type {Awaited<ReturnType<typeof startTestServer>>} */
let server;

before(async () => {
  server = await startTestServer();
});

after(() => server.stop());

/** @param {string} [cookie] */
const jsonHeaders = (cookie) => ({
  'Content-Type': 'application/json',
  Origin: server.origin,
  ...(cookie ? { Cookie: cookie } : {}),
});

/** Gast anlegen und Cookie zurückgeben */
async function guestCookie() {
  const res = await request(server.port, 'POST', '/api/auth/sign-in/anonymous', { headers: jsonHeaders(), body: '{}' });
  assert.equal(res.status, 200);
  return cookiesFrom(res.headers);
}

/**
 * @param {string} number
 * @param {string} [cookie]
 */
async function lookup(number, cookie) {
  const res = await request(server.port, 'GET', `/api/modules/${number}`, { headers: cookie ? { Cookie: cookie } : {} });
  assert.equal(res.status, 200, res.text);
  assert.equal(res.headers['cache-control'], 'no-store');
  return res.json;
}

/**
 * @param {string} number
 * @param {unknown} examDate
 * @param {string} cookie
 */
function putExamDate(number, examDate, cookie) {
  return request(server.port, 'PUT', `/api/my-modules/${number}/exam-date`, {
    headers: jsonHeaders(cookie), body: JSON.stringify({ examDate }),
  });
}

/** @param {number} days */
const daysFromNow = (days) => new Date(Date.now() + days * 24 * 60 * 60_000).toISOString().slice(0, 10);

test('Nachschlagen: vorbereitet, ohne Beschreibung, ausserhalb des Pilots, unbekannt', async () => {
  const ready = await lookup('901');
  assert.equal(ready.state, 'ready');
  assert.equal(ready.module.title, 'Testmodul Serverdienste einrichten');
  assert.equal(ready.module.versionLabel, '2.0');
  assert.deepEqual(ready.module.objectives.map((/** @type {{ number: number }} */ o) => o.number), [1, 2, 3]);
  assert.equal(ready.officialUrl, 'https://www.modulbaukasten.ch/module/901/2/de-DE');
  assert.equal(ready.canSave, false);
  assert.equal(ready.isGuest, false);
  assert.equal(ready.examDate, null);
  // Mit Gast-Session: speichern möglich, und die Seite erfährt, dass es ein Gast ist (für den Hinweis)
  const asGuest = await lookup('901', await guestCookie());
  assert.deepEqual([asGuest.canSave, asGuest.isGuest], [true, true]);

  const notPrepared = await lookup('902');
  assert.equal(notPrepared.state, 'not_prepared');
  assert.equal(notPrepared.module, null);
  assert.equal(notPrepared.officialUrl, 'https://www.modulbaukasten.ch/module/902/1/de-DE');

  assert.equal((await lookup('903')).state, 'not_in_pilot');
  const unknown = await lookup('999');
  assert.equal(unknown.state, 'unknown');
  assert.equal(unknown.officialUrl, null);

  for (const bad of ['0123', '12', '1234', 'abc']) {
    assert.equal((await request(server.port, 'GET', `/api/modules/${bad}`)).status, 404, bad);
  }
});

test('Modulliste: nur Module, die sich öffnen lassen, mit Nummer und Titel', async () => {
  const res = await request(server.port, 'GET', '/api/modules');
  assert.equal(res.status, 200);
  assert.equal(res.headers['cache-control'], 'no-store');
  const numbers = res.json.modules.map((/** @type {{ number: string }} */ m) => m.number);
  assert.ok(numbers.includes('901'));
  assert.ok(!numbers.includes('902') && !numbers.includes('903'), numbers.join());
  assert.deepEqual(res.json.modules.find((/** @type {{ number: string }} */ m) => m.number === '901'),
    { number: '901', title: 'Testmodul Serverdienste einrichten', language: 'de' });
  assert.equal((await request(server.port, 'POST', '/api/modules', { headers: jsonHeaders(), body: '{}' })).status, 405);
});

test('«My modules»: nur mit Session, nur vorbereitete Module', async () => {
  const anonymous = await request(server.port, 'POST', '/api/my-modules/901', { headers: jsonHeaders(), body: '{}' });
  assert.equal(anonymous.status, 401);

  const cookie = await guestCookie();
  assert.equal((await request(server.port, 'POST', '/api/my-modules/902', { headers: jsonHeaders(cookie), body: '{}' })).status, 404);
  assert.equal((await request(server.port, 'POST', '/api/my-modules/901', { headers: jsonHeaders(cookie), body: '{}' })).status, 200);
  const list = await request(server.port, 'GET', '/api/my-modules', { headers: { Cookie: cookie } });
  assert.deepEqual(list.json.modules.map((/** @type {any} */ m) => [m.number, m.title, m.examDate]),
    [['901', 'Testmodul Serverdienste einrichten', null]]);

  const empty = await request(server.port, 'GET', '/api/my-modules');
  assert.deepEqual(empty.json, { modules: [] });
});

test('Prüfungsdatum: speichern, lesen, löschen; ungültige Werte und fremde Anfragen werden abgelehnt', async () => {
  const cookie = await guestCookie();
  const date = daysFromNow(30);
  assert.equal((await putExamDate('901', date, cookie)).status, 200);
  assert.equal((await lookup('901', cookie)).examDate, date);
  assert.equal((await lookup('901', cookie)).canSave, true);

  for (const bad of ['2026-13-01', '2026-02-30', '01.02.2026', '', 42, daysFromNow(5 * 366), daysFromNow(-400)]) {
    const res = await putExamDate('901', bad, cookie);
    assert.equal(res.status, 400, String(bad));
  }
  assert.equal((await putExamDate('902', date, cookie)).status, 404);
  assert.equal((await putExamDate('901', date, '')).status, 401);

  const wrongType = await request(server.port, 'PUT', '/api/my-modules/901/exam-date', {
    headers: { ...jsonHeaders(cookie), 'Content-Type': 'text/plain' }, body: JSON.stringify({ examDate: date }),
  });
  assert.equal(wrongType.status, 415);
  const tooLarge = await request(server.port, 'PUT', '/api/my-modules/901/exam-date', {
    headers: jsonHeaders(cookie), body: JSON.stringify({ examDate: date, padding: 'x'.repeat(20_000) }),
  });
  assert.equal(tooLarge.status, 413);
  const foreign = await request(server.port, 'PUT', '/api/my-modules/901/exam-date', {
    headers: { ...jsonHeaders(cookie), Origin: 'http://evil.example' }, body: JSON.stringify({ examDate: null }),
  });
  assert.equal(foreign.status, 403);
  assert.equal((await lookup('901', cookie)).examDate, date);

  assert.equal((await putExamDate('901', null, cookie)).status, 200);
  assert.equal((await lookup('901', cookie)).examDate, null);
});

test('Gast meldet sich an: Module und Prüfungsdatum gehen ins Konto über', async () => {
  const cookie = await guestCookie();
  await request(server.port, 'POST', '/api/my-modules/901', { headers: jsonHeaders(cookie), body: '{}' });
  const date = daysFromNow(14);
  await putExamDate('901', date, cookie);

  const link = await request(server.port, 'POST', '/api/auth/sign-in/magic-link', {
    headers: jsonHeaders(cookie), body: JSON.stringify({ email: 'module.owner@stu.gbchur.ch' }),
  });
  assert.equal(link.status, 200);
  const token = new URLSearchParams(new URL(server.sent[server.sent.length - 1].url).hash.slice(1)).get('token') ?? '';
  // Wie die Bestätigungsseite: eigener Header und callbackURL (ohne beides lehnt der Server ab)
  const params = new URLSearchParams({ token, callbackURL: '/login/confirm?signed-in=1', errorCallbackURL: '/login/confirm' });
  const verified = await request(server.port, 'GET', `/api/auth/magic-link/verify?${params}`, {
    headers: { Cookie: cookie, 'X-StudyMate-Confirm': '1' },
  });
  assert.equal(verified.status, 302);
  const userCookie = cookiesFrom(verified.headers, cookie);
  const list = await request(server.port, 'GET', '/api/my-modules', { headers: { Cookie: userCookie } });
  assert.deepEqual(list.json.modules.map((/** @type {any} */ m) => [m.number, m.examDate]), [['901', date]]);
});

test('Übernahme vom Gast: Das spätere Prüfungsdatum gilt, ein vergangenes des Kontos verdrängt nichts', () => {
  const db = server.app.db;
  const stamp = new Date().toISOString();
  /** @param {string} id */
  const user = (id) => db.prepare(`INSERT INTO "user" (id, name, email, emailVerified, createdAt, updatedAt, isAnonymous)
    VALUES (?, '', ?, 0, ?, ?, 0)`).run(id, `${id}@stu.gbchur.ch`, stamp, stamp);
  /** @param {string} id @param {string | null} date */
  const setDate = (id, date) => db.prepare(`INSERT INTO user_module (user_id, module_number, exam_date, last_opened_at)
    VALUES (?, '901', ?, ?) ON CONFLICT (user_id, module_number) DO UPDATE SET exam_date = excluded.exam_date`).run(id, date, stamp);
  /** @param {string} id */
  const dateOf = (id) => db.prepare("SELECT exam_date FROM user_module WHERE user_id = ? AND module_number = '901'").get(id)?.exam_date;

  // [Konto, Gast, erwartet]: das spätere gilt; fehlt eines, gilt das andere
  const cases = [
    [daysFromNow(-10), daysFromNow(20), daysFromNow(20)],
    [daysFromNow(20), daysFromNow(5), daysFromNow(20)],
    [daysFromNow(20), null, daysFromNow(20)],
    [null, daysFromNow(5), daysFromNow(5)],
  ];
  cases.forEach(([accountDate, guestDate, expected], index) => {
    user(`merge-account-${index}`);
    user(`merge-guest-${index}`);
    setDate(`merge-account-${index}`, accountDate);
    setDate(`merge-guest-${index}`, guestDate);
    assert.equal(moveGuestData(db, `merge-guest-${index}`, `merge-account-${index}`), true);
    assert.equal(dateOf(`merge-account-${index}`), expected, `Fall ${index + 1}`);
    assert.equal(dateOf(`merge-guest-${index}`), undefined);
  });
});

test('isValidExamDate: echte Kalenderdaten in einem sinnvollen Zeitraum', () => {
  const now = new Date('2026-10-29T12:00:00Z');
  assert.equal(isValidExamDate('2026-11-15', now), true);
  assert.equal(isValidExamDate('2028-02-29', now), true);
  assert.equal(isValidExamDate('2027-02-29', now), false);
  assert.equal(isValidExamDate('2030-01-01', now), false);
  assert.equal(isValidExamDate('2025-01-01', now), false);
  assert.equal(isValidExamDate(null, now), false);
  assert.equal(isValidExamDate('2026-11-15T00:00', now), false);
});

test('examDateRange: Grenzen in UTC-Tagen, beide Grenzen gelten noch', () => {
  // Kurz vor Mitternacht UTC zählt noch der alte Tag, auch wenn es in der Schweiz schon der nächste ist
  const now = new Date('2026-10-29T23:30:00Z');
  const { min, max } = examDateRange(now);
  assert.deepEqual({ min, max }, { min: '2025-10-28', max: '2029-10-31' });
  assert.equal(isValidExamDate(min, now), true);
  assert.equal(isValidExamDate(max, now), true);
  assert.equal(isValidExamDate('2025-10-27', now), false);
  assert.equal(isValidExamDate('2029-11-01', now), false);
});

test('«My modules»: zuletzt geöffnetes Modul zuerst', async () => {
  saveModule(server.app.db, { ...MODULE_901, number: '904', version: 1, versionLabel: '1.0', title: 'Testmodul Zweitmodul' },
    { sourceFile: 'module-904.js', sourceSha256: 'test' });
  const cookie = await guestCookie();
  /** @param {string} number */
  const open = async (number) => {
    assert.equal((await request(server.port, 'POST', `/api/my-modules/${number}`, { headers: jsonHeaders(cookie), body: '{}' })).status, 200);
    await new Promise((resolve) => setTimeout(resolve, 5));
  };
  const order = async () => (await request(server.port, 'GET', '/api/my-modules', { headers: { Cookie: cookie } }))
    .json.modules.map((/** @type {any} */ m) => m.number);
  await open('901');
  await open('904');
  assert.deepEqual(await order(), ['904', '901']);
  await open('901');
  assert.deepEqual(await order(), ['901', '904']);
});

test('Schreiben verlangt JSON; PUT braucht genau das Feld examDate, sonst bleibt das Datum', async () => {
  const cookie = await guestCookie();
  const asText = await request(server.port, 'POST', '/api/my-modules/901', {
    headers: { ...jsonHeaders(cookie), 'Content-Type': 'text/plain' }, body: '{}',
  });
  assert.equal(asText.status, 415);
  const date = daysFromNow(30);
  assert.equal((await putExamDate('901', date, cookie)).status, 200);
  for (const body of ['{}', '{"examdate":"2027-01-01"}', '[]', 'null', '"2027-01-01"']) {
    const res = await request(server.port, 'PUT', '/api/my-modules/901/exam-date', { headers: jsonHeaders(cookie), body });
    assert.equal(res.status, 400, body);
    assert.equal(res.json?.error, 'invalid_body', body);
  }
  assert.equal((await lookup('901', cookie)).examDate, date, 'ungültige Bodies löschen nichts');
});

test('Ohne Modulkatalog: eigener Zustand statt «unknown», Warnung beim Start', async () => {
  const lines = await captureConsole(async () => {
    const bare = await startTestServer({ catalogFile: path.join(import.meta.dirname, 'fixtures', 'gibt-es-nicht.json') });
    try {
      const res = await request(bare.port, 'GET', '/api/modules/901');
      assert.equal(res.status, 200);
      assert.equal(res.json.state, 'no_catalog');
      assert.equal(res.json.officialUrl, null);
      assert.deepEqual((await request(bare.port, 'GET', '/api/modules')).json, { modules: [] });
    } finally {
      await bare.stop();
    }
  });
  assert.ok(lines.some((line) => line.includes('Kein Modulkatalog') && line.includes('build-catalog')), lines.join('\n'));
});
