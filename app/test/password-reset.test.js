// «Passwort vergessen» über die echte HTTP-Schnittstelle: Link anfordern, neues Passwort setzen,
// einmalig und befristet, Token nur gehasht, keine Auskunft über bestehende Konten, Limits.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { RESET_VALID_SECONDS } from '../server/auth.js';
import { authClient } from './helpers/auth-client.js';
import { FAILING_MAIL_PREFIX, cookiesFrom, request, startTestServer } from './helpers/test-server.js';

/** @type {Awaited<ReturnType<typeof startTestServer>>} */
let server;

before(async () => {
  server = await startTestServer();
});

after(() => server.stop());

const { sameOrigin, requestLink, lastToken, verify, session } = authClient(() => server);

/**
 * @param {string} route z. B. /sign-up/email
 * @param {Record<string, unknown>} body
 * @param {Record<string, string>} [headers]
 */
const post = (route, body, headers = sameOrigin()) => request(server.port, 'POST', `/api/auth${route}`, {
  headers, body: JSON.stringify(body),
});

/** @param {string} email */
const requestReset = (email) => post('/request-password-reset', { email });

/**
 * @param {string} token
 * @param {string} newPassword
 */
const resetPassword = (token, newPassword) => post('/reset-password', { token, newPassword });

/**
 * @param {string} email
 * @param {string} password
 */
async function signUp(email, password) {
  const res = await post('/sign-up/email', { email, password, name: email.split('@')[0] });
  assert.equal(res.status, 200, res.text);
  return cookiesFrom(res.headers);
}

/**
 * @param {string} email
 * @param {string} password
 */
const signIn = (email, password) => post('/sign-in/email', { email, password });

/** Token aus dem zuletzt «verschickten» Link zum Zurücksetzen */
function lastResetToken() {
  const url = new URL(server.resets[server.resets.length - 1].url);
  return new URLSearchParams(url.hash.slice(1)).get('token') ?? '';
}

const resetRows = () => Number(server.app.db.prepare('SELECT count(*) AS n FROM verification WHERE value NOT LIKE \'{%\'').get()?.n);

test('Passwort vergessen: Link anfordern, neues Passwort setzen, alte Sessions sind beendet, Link gilt nur einmal', async () => {
  const email = 'vergesslich@gmail.com';
  const firstDevice = await signUp(email, 'altes-passwort');
  const secondDevice = cookiesFrom((await signIn(email, 'altes-passwort')).headers);

  const requested = await requestReset(email);
  assert.equal(requested.status, 200, requested.text);
  assert.equal(requested.json?.status, true);
  const mail = server.resets[server.resets.length - 1];
  assert.equal(mail.email, email);
  assert.ok(mail.url.startsWith(`${server.origin}/login/reset#token=`), mail.url);

  const token = lastResetToken();
  assert.ok(token.length >= 16, token);
  for (const row of server.app.db.prepare('SELECT identifier, value FROM verification').all()) {
    assert.ok(!String(row.identifier).includes(token), 'Token im Klartext gespeichert');
  }
  // Die Seite selbst verbraucht nichts (Link-Scanner)
  assert.equal((await request(server.port, 'GET', '/login/reset')).status, 200);

  const tooShort = await resetPassword(token, 'kurz');
  assert.equal(tooShort.status, 400, tooShort.text);
  assert.equal(tooShort.json?.code, 'PASSWORD_TOO_SHORT');

  const done = await resetPassword(token, 'neues-passwort');
  assert.equal(done.status, 200, done.text);
  assert.doesNotMatch(String(done.headers['set-cookie'] ?? ''), /session_token=[^;]/, 'Zurücksetzen meldet nicht an');

  assert.equal((await session(firstDevice)).user, null, 'erstes Gerät abgemeldet');
  assert.equal((await session(secondDevice)).user, null, 'zweites Gerät abgemeldet');
  assert.equal((await signIn(email, 'altes-passwort')).status, 401, 'altes Passwort gilt nicht mehr');
  const signedIn = await signIn(email, 'neues-passwort');
  assert.equal(signedIn.status, 200, signedIn.text);
  assert.deepEqual((await session(cookiesFrom(signedIn.headers))).user, { isGuest: false, email });

  const again = await resetPassword(token, 'drittes-passwort');
  assert.equal(again.status, 400, again.text);
  assert.equal(again.json?.code, 'INVALID_TOKEN');
});

test('Nach dem Zurücksetzen verfallen auch die anderen angeforderten Links des Kontos', async () => {
  const email = 'zwei.links@gmail.com';
  await signUp(email, 'altes-passwort');
  assert.equal((await requestReset(email)).status, 200);
  const first = lastResetToken();
  assert.equal((await requestReset(email)).status, 200);
  const second = lastResetToken();
  assert.notEqual(first, second);
  assert.equal((await resetPassword(second, 'neues-passwort')).status, 200);
  const old = await resetPassword(first, 'anderes-passwort');
  assert.equal(old.status, 400, old.text);
  assert.equal(old.json?.code, 'INVALID_TOKEN');
  assert.equal((await signIn(email, 'neues-passwort')).status, 200);
});

test('Unbekannte Adresse: dieselbe Antwort wie bei einem Konto, aber kein Link', async () => {
  const before = server.resets.length;
  const res = await requestReset('niemand.hier@gmail.com');
  assert.equal(res.status, 200, res.text);
  assert.equal(res.json?.status, true);
  assert.equal(server.resets.length, before);
});

test('Ungültige oder nicht normalisierte Adressen: 400; fremde Website: 403; kein Link', async () => {
  const before = server.resets.length;
  for (const email of ['max', 'max@gmail', ' vergesslich@gmail.com', 'Vergesslich@Gmail.com', 'a@b@gmail.com']) {
    const res = await requestReset(email);
    assert.equal(res.status, 400, email);
  }
  const foreign = await post('/request-password-reset', { email: 'vergesslich@gmail.com' }, { 'Content-Type': 'application/json', Origin: 'http://evil.example' });
  assert.equal(foreign.status, 403);
  const foreignReset = await post('/reset-password', { token: 'x'.repeat(24), newPassword: 'neues-passwort' }, { 'Content-Type': 'application/json', Origin: 'http://evil.example' });
  assert.equal(foreignReset.status, 403);
  assert.equal(server.resets.length, before);
});

test('Falsches und abgelaufenes Token werden abgelehnt', async () => {
  const email = 'abgelaufen@gmail.com';
  await signUp(email, 'altes-passwort');
  assert.equal((await resetPassword('gibtesnicht'.repeat(3), 'neues-passwort')).json?.code, 'INVALID_TOKEN');

  assert.equal((await requestReset(email)).status, 200);
  const token = lastResetToken();
  server.app.db.prepare('UPDATE verification SET expiresAt = ? WHERE value NOT LIKE \'{%\'').run(new Date(Date.now() - 1000).toISOString());
  const expired = await resetPassword(token, 'neues-passwort');
  assert.equal(expired.status, 400, expired.text);
  assert.equal(expired.json?.code, 'INVALID_TOKEN');
  assert.equal((await signIn(email, 'altes-passwort')).status, 200, 'Passwort unverändert');
});

test('Link gilt 30 Minuten', async () => {
  assert.equal(RESET_VALID_SECONDS, 1800);
  await signUp('dreissig.minuten@gmail.com', 'altes-passwort');
  const start = Date.now();
  assert.equal((await requestReset('dreissig.minuten@gmail.com')).status, 200);
  const rows = server.app.db.prepare('SELECT expiresAt FROM verification WHERE value NOT LIKE \'{%\' ORDER BY createdAt DESC LIMIT 1').all();
  const expires = new Date(String(rows[0]?.expiresAt)).getTime();
  assert.ok(Math.abs(expires - (start + RESET_VALID_SECONDS * 1000)) < 10_000, String(rows[0]?.expiresAt));
});

test('Höchstens 3 Links pro Adresse in 15 Minuten; die Antwort bleibt gleich, überzählige Tokens werden nicht gespeichert', async () => {
  const email = 'oft.vergessen@gmail.com';
  await signUp(email, 'altes-passwort');
  const before = server.resets.length;
  for (let i = 0; i < 3; i++) assert.equal((await requestReset(email)).status, 200);
  assert.equal(server.resets.length, before + 3);
  const rows = resetRows();
  const fourth = await requestReset(email);
  assert.equal(fourth.status, 200, fourth.text);
  assert.equal(fourth.json?.status, true);
  assert.equal(server.resets.length, before + 3, 'kein vierter Link');
  assert.equal(resetRows(), rows, 'überzähliges Token gelöscht');
  // Anmeldelinks zählen getrennt
  assert.equal((await requestLink('oft.vergessen@stu.gbchur.ch')).status, 200);
});

test('Versand scheitert: dieselbe Antwort, Token gelöscht, Meldung ohne Adresse im Log', async () => {
  const email = `${FAILING_MAIL_PREFIX}reset@gmail.com`;
  await signUp(email, 'altes-passwort');
  const rows = resetRows();
  /** @type {string[]} */
  const lines = [];
  const original = console.error;
  console.error = (...args) => void lines.push(args.map(String).join(' '));
  let res;
  try {
    res = await requestReset(email);
  } finally {
    console.error = original;
  }
  assert.equal(res.status, 200, res.text);
  assert.equal(res.json?.status, true);
  assert.equal(resetRows(), rows);
  assert.ok(lines.some((line) => line.includes('nicht verschickt')), lines.join('\n'));
  assert.ok(!lines.some((line) => line.includes(email)), 'Adresse im Log');
});

test('Konto nur mit Anmeldelink (Schuladresse): Passwort zum ersten Mal setzen', async () => {
  const email = 'nur.link@stu.gbchur.ch';
  assert.equal((await requestLink(email)).status, 200);
  assert.equal((await verify(lastToken())).status, 302);
  assert.equal((await requestReset(email)).status, 200);
  assert.equal((await resetPassword(lastResetToken(), 'erstes-passwort')).status, 200);
  assert.equal((await signIn(email, 'erstes-passwort')).status, 200);
});

test('Gäste bekommen keinen Link (kein Passwort, keine echte Adresse)', async () => {
  const guest = await post('/sign-in/anonymous', {});
  assert.equal(guest.status, 200, guest.text);
  const row = server.app.db.prepare('SELECT email FROM "user" WHERE "isAnonymous" = 1 ORDER BY createdAt DESC LIMIT 1').get();
  const before = server.resets.length;
  const rows = resetRows();
  const res = await requestReset(String(row?.email));
  assert.ok(res.status === 200 || res.status === 400, res.text);
  assert.equal(server.resets.length, before);
  assert.equal(resetRows(), rows);
});
