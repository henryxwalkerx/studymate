// Module nachschlagen, «My modules» und Prüfungsdatum über die echte HTTP-Schnittstelle
// (synthetischer Katalog: 901 vorbereitet, 902 ohne Beschreibung, 903 ausserhalb des Pilots).
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { examDateRange, isValidExamDate } from '../shared/exam-date.js';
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
  assert.equal(ready.examDate, null);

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

test('«My modules»: nur mit Session, nur vorbereitete Module, zuletzt geöffnete zuerst', async () => {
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
  const verified = await request(server.port, 'GET', `/api/auth/magic-link/verify?token=${token}`, {
    headers: { Cookie: cookie, 'X-StudyMate-Confirm': '1' },
  });
  assert.equal(verified.status, 200);
  const userCookie = cookiesFrom(verified.headers, cookie);
  const list = await request(server.port, 'GET', '/api/my-modules', { headers: { Cookie: userCookie } });
  assert.deepEqual(list.json.modules.map((/** @type {any} */ m) => [m.number, m.examDate]), [['901', date]]);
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
