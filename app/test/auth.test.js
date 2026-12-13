// Anmeldung über die echte HTTP-Schnittstelle: Magic Link mit Bestätigungsseite, Domain-Sperre,
// Limits, Gäste, Abmelden und Datensparsamkeit.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { cleanupGuests, moveGuestData } from '../server/guests.js';
import { createDevMailer } from '../server/mailer.js';
import { loadAuthSecret } from '../server/secret.js';
import { authClient } from './helpers/auth-client.js';
import { cookiesFrom, request, startTestServer } from './helpers/test-server.js';

/** @type {Awaited<ReturnType<typeof startTestServer>>} */
let server;

before(async () => {
  server = await startTestServer();
});

after(() => server.stop());

const { sameOrigin, requestLink, lastToken, verify, session } = authClient(() => server);

test('Magic Link: Link auf die Bestätigungsseite, Token nur gehasht gespeichert, Anmelden, einmalig', async () => {
  // Leerzeichen entfernt der Browser vor dem Senden (checkSchoolEmail); Better Auth lehnt sie ab
  assert.equal((await requestLink('  max.muster@stu.gbchur.ch ')).status, 400);
  const res = await requestLink('Max.Muster@STU.GBCHUR.CH');
  assert.equal(res.status, 200, res.text);
  const mail = server.sent[server.sent.length - 1];
  assert.equal(mail.email, 'max.muster@stu.gbchur.ch');
  assert.ok(mail.url.startsWith(`${server.origin}/login/confirm#token=`), mail.url);

  const token = lastToken();
  assert.match(token, /^[A-Za-z]{32}$/);
  const stored = server.app.db.prepare('SELECT identifier, value FROM verification').all();
  assert.ok(stored.length > 0);
  for (const row of stored) assert.ok(!String(row.identifier).includes(token), 'Token im Klartext gespeichert');

  // Die Bestätigungsseite selbst verbraucht nichts (Link-Scanner)
  assert.equal((await request(server.port, 'GET', '/login/confirm')).status, 200);

  const verified = await verify(token);
  assert.equal(verified.status, 302, verified.text);
  assert.equal(verified.headers.location, `${server.origin}/login/confirm?signed-in=1`);
  assert.doesNotMatch(verified.text, /token/i, 'Session-Token nicht im Body (nur im HttpOnly-Cookie)');
  const cookie = cookiesFrom(verified.headers);
  assert.match(cookie, /session_token=/);
  const setCookie = String(verified.headers['set-cookie']);
  assert.match(setCookie, /HttpOnly/i);
  assert.match(setCookie, /SameSite=Lax/i);

  assert.deepEqual((await session(cookie)).user, { isGuest: false, email: 'max.muster@stu.gbchur.ch' });

  const again = await verify(token);
  assert.equal(again.status, 302);
  assert.match(String(again.headers.location), /\/login\/confirm\?error=INVALID_TOKEN/);
});

test('Datensparsam: Sessions speichern weder IP noch Browserkennung', async () => {
  const rows = server.app.db.prepare('SELECT ipAddress, userAgent FROM session').all();
  assert.ok(rows.length > 0);
  for (const row of rows) {
    assert.equal(row.ipAddress, null);
    assert.equal(row.userAgent, null);
  }
});

test('Fremde Domains: 400, keine Mail', async () => {
  const before = server.sent.length;
  for (const email of ['max@gmail.com', 'max@evil.stu.gbchur.ch', 'max@stu.gbchur.ch.evil.com', 'a@b@stu.gbchur.ch']) {
    const res = await requestLink(email);
    assert.equal(res.status, 400, email);
    assert.equal(res.json?.code, 'DOMAIN_NOT_ALLOWED', email);
  }
  assert.equal(server.sent.length, before);
});

test('Höchstens 3 Links pro Adresse in 15 Minuten; andere Adressen sind nicht betroffen', async () => {
  for (let i = 0; i < 3; i++) assert.equal((await requestLink('limit.test@stu.gbchur.ch')).status, 200);
  const fourth = await requestLink('Limit.Test@stu.gbchur.ch');
  assert.equal(fourth.status, 429);
  assert.equal(fourth.json?.code, 'ADDRESS_RATE_LIMITED');
  assert.equal((await requestLink('other.person@stu.gbchur.ch')).status, 200);
});

test('Eine ganze Klasse hinter einer IP kommt durch (25 Adressen)', async () => {
  for (let i = 0; i < 25; i++) {
    const res = await requestLink(`klasse.${i}@stu.gbchur.ch`);
    assert.equal(res.status, 200, `Lernende ${i}: ${res.status}`);
  }
});

test('Abgelaufener Link wird abgelehnt', async () => {
  assert.equal((await requestLink('expired.link@stu.gbchur.ch')).status, 200);
  const token = lastToken();
  server.app.db.prepare("UPDATE verification SET expiresAt = '2000-01-01T00:00:00.000Z'").run();
  const res = await verify(token);
  assert.equal(res.status, 302);
  assert.match(String(res.headers.location), /error=/);
});

test('Fremde Website: Link anfordern und Abmelden werden abgelehnt', async () => {
  const foreign = await request(server.port, 'POST', '/api/auth/sign-in/magic-link', {
    headers: { 'Content-Type': 'application/json', Origin: 'http://evil.example' },
    body: JSON.stringify({ email: 'csrf.test@stu.gbchur.ch' }),
  });
  assert.equal(foreign.status, 403);

  assert.equal((await requestLink('signout.test@stu.gbchur.ch')).status, 200);
  const cookie = cookiesFrom((await verify(lastToken())).headers);
  const noOrigin = await request(server.port, 'POST', '/api/auth/sign-out', { headers: { Cookie: cookie } });
  assert.equal(noOrigin.status, 403);
  const evil = await request(server.port, 'POST', '/api/auth/sign-out', {
    headers: { Cookie: cookie, Origin: 'http://evil.example', 'Content-Type': 'application/json' }, body: '{}',
  });
  assert.equal(evil.status, 403);
  assert.equal((await session(cookie)).user?.email, 'signout.test@stu.gbchur.ch');
});

test('Eigene API: Schreibzugriffe nur mit eigener Origin', async () => {
  const noOrigin = await request(server.port, 'POST', '/api/session', { headers: { 'Content-Type': 'application/json' }, body: '{}' });
  assert.equal(noOrigin.status, 403);
  const own = await request(server.port, 'POST', '/api/session', { headers: sameOrigin(), body: '{}' });
  assert.equal(own.status, 405);
  assert.equal((await request(server.port, 'GET', '/api/unknown')).status, 404);
});

test('Abmelden löscht die Session', async () => {
  assert.equal((await requestLink('logout.flow@stu.gbchur.ch')).status, 200);
  const cookie = cookiesFrom((await verify(lastToken())).headers);
  assert.equal((await session(cookie)).user?.email, 'logout.flow@stu.gbchur.ch');
  const out = await request(server.port, 'POST', '/api/auth/sign-out', { headers: sameOrigin(cookie), body: '{}' });
  assert.equal(out.status, 200, out.text);
  assert.match(String(out.headers['set-cookie']), /Max-Age=0/i);
  assert.equal((await session(cookie)).user, null);
});

test('Gast: anlegen, dann im selben Browser anmelden – der Gast wird zum Konto', async () => {
  const guest = await request(server.port, 'POST', '/api/auth/sign-in/anonymous', { headers: sameOrigin(), body: '{}' });
  assert.equal(guest.status, 200, guest.text);
  const guestCookie = cookiesFrom(guest.headers);
  assert.deepEqual((await session(guestCookie)).user, { isGuest: true, email: null });
  const guestCount = () => Number(server.app.db.prepare('SELECT count(*) AS n FROM "user" WHERE "isAnonymous" = 1').get()?.n);
  const guestsBefore = guestCount();

  assert.equal((await requestLink('guest.to.user@stu.gbchur.ch', guestCookie)).status, 200);
  const verified = await verify(lastToken(), guestCookie);
  assert.equal(verified.status, 302, verified.text);
  const userCookie = cookiesFrom(verified.headers, guestCookie);
  assert.deepEqual((await session(userCookie)).user, { isGuest: false, email: 'guest.to.user@stu.gbchur.ch' });
  assert.equal(guestCount(), guestsBefore - 1, 'der Gast wurde nach der Übernahme gelöscht');
});

test('moveGuestData führt pro Tabelle zusammen, lässt Doppelte weg und wirft nie', () => {
  const db = server.app.db;
  db.exec('CREATE TABLE IF NOT EXISTS move_test (user_id TEXT NOT NULL, item TEXT NOT NULL, UNIQUE (user_id, item))');
  db.prepare('INSERT INTO move_test VALUES (?, ?), (?, ?), (?, ?)').run('guest-1', 'a', 'guest-1', 'b', 'user-1', 'b');
  const merges = { move_test: 'INSERT OR IGNORE INTO move_test (user_id, item) SELECT ?, item FROM move_test WHERE user_id = ?' };
  assert.equal(moveGuestData(db, 'guest-1', 'user-1', merges), true);
  const rows = db.prepare('SELECT user_id, item FROM move_test ORDER BY item').all();
  assert.deepEqual(rows.map((row) => `${row.user_id}:${row.item}`), ['user-1:a', 'user-1:b']);
  assert.equal(moveGuestData(db, 'guest-1', 'user-1', { table_that_does_not_exist: 'INSERT INTO table_that_does_not_exist SELECT ?, ?' }), false);
});

test('Gast → Konto: «Meine Module» zusammenführen – das spätere Datum gilt, Lücken füllt der Gast', () => {
  const db = server.app.db;
  const now = new Date().toISOString();
  const insertUser = db.prepare(`INSERT INTO "user" (id, name, email, emailVerified, createdAt, updatedAt, isAnonymous)
    VALUES (?, '', ?, 0, ?, ?, ?)`);
  insertUser.run('merge-guest', 'merge-guest@anon.invalid', now, now, 1);
  insertUser.run('merge-user', 'merge.user@stu.gbchur.ch', now, now, 0);
  const row = db.prepare('INSERT INTO user_module (user_id, module_number, exam_date, last_opened_at) VALUES (?, ?, ?, ?)');
  // Konto: 901 ohne Datum, 902 mit Datum. Gast: 901 und 902 mit Datum, dazu 903
  row.run('merge-user', '901', null, '2026-10-01T10:00:00.000Z');
  row.run('merge-user', '902', '2026-12-01', '2026-10-20T10:00:00.000Z');
  row.run('merge-guest', '901', '2027-03-15', '2026-10-25T10:00:00.000Z');
  row.run('merge-guest', '902', '2027-01-10', '2026-10-05T10:00:00.000Z');
  row.run('merge-guest', '903', '2027-02-02', '2026-10-26T10:00:00.000Z');
  assert.equal(moveGuestData(db, 'merge-guest', 'merge-user'), true);
  const rows = db.prepare(`SELECT user_id, module_number, exam_date, last_opened_at FROM user_module
    WHERE user_id IN ('merge-guest', 'merge-user') ORDER BY module_number`).all();
  assert.deepEqual(rows.map((r) => [r.user_id, r.module_number, r.exam_date, r.last_opened_at]), [
    ['merge-user', '901', '2027-03-15', '2026-10-25T10:00:00.000Z'],
    ['merge-user', '902', '2027-01-10', '2026-10-20T10:00:00.000Z'],
    ['merge-user', '903', '2027-02-02', '2026-10-26T10:00:00.000Z'],
  ]);
});

test('cleanupGuests löscht nur alte Gäste ohne gültige Session', () => {
  const db = server.app.db;
  const insert = db.prepare(`INSERT INTO "user" (id, name, email, emailVerified, createdAt, updatedAt, isAnonymous)
    VALUES (?, '', ?, 0, ?, ?, ?)`);
  const old = new Date(Date.now() - 40 * 24 * 60 * 60_000).toISOString();
  const recent = new Date().toISOString();
  insert.run('old-guest', 'old-guest@anonymous.placeholder.invalid', old, old, 1);
  insert.run('new-guest', 'new-guest@anonymous.placeholder.invalid', recent, recent, 1);
  insert.run('old-user', 'old.user@stu.gbchur.ch', old, old, 0);
  assert.equal(cleanupGuests(db), 1);
  const ids = db.prepare(`SELECT id FROM "user" WHERE id IN ('old-guest', 'new-guest', 'old-user') ORDER BY id`).all();
  assert.deepEqual(ids.map((row) => row.id), ['new-guest', 'old-user']);
});

test('Secret: im Betrieb Pflicht, mindestens 32 Zeichen, in der Entwicklung einmal erzeugt (nur für dich lesbar)', () => {
  const dir = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'studymate-secret-'));
  try {
    const secretFile = path.join(dir, 'var', 'auth-secret');
    assert.throws(() => loadAuthSecret({ mode: 'production', authSecret: undefined, secretFile }), /fehlt/);
    assert.throws(() => loadAuthSecret({ mode: 'development', authSecret: 'zu-kurz', secretFile }), /kürzer/);
    const first = loadAuthSecret({ mode: 'development', authSecret: undefined, secretFile });
    assert.ok(first.length >= 32);
    assert.equal(fs.statSync(secretFile).mode & 0o777, 0o600);
    assert.equal(loadAuthSecret({ mode: 'development', authSecret: undefined, secretFile }), first);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Entwicklungs-Mailer: Link im Terminal und in der Outbox, keine Mail', async () => {
  const dir = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'studymate-mailer-'));
  try {
    /** @type {string[]} */
    const lines = [];
    const outboxFile = path.join(dir, 'outbox.jsonl');
    const mailer = createDevMailer({ outboxFile, log: (text) => void lines.push(text) });
    assert.equal(mailer.delivery, 'terminal');
    await mailer.sendSignInLink({ email: 'a.b@stu.gbchur.ch', url: 'http://127.0.0.1:1/login/confirm#token=x' });
    assert.match(lines.join(''), /keine Mail verschickt/);
    const entry = JSON.parse(fs.readFileSync(outboxFile, 'utf8').trim());
    assert.equal(entry.email, 'a.b@stu.gbchur.ch');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Session läuft weiter: Verlängert Better Auth sie, bekommt der Browser ein neues Cookie (sonst nach 7 Tagen abgemeldet)', async () => {
  const guest = await request(server.port, 'POST', '/api/auth/sign-in/anonymous', { headers: sameOrigin(), body: '{}' });
  const cookie = cookiesFrom(guest.headers);
  const fresh = await request(server.port, 'GET', '/api/session', { headers: { Cookie: cookie } });
  assert.equal(fresh.headers['set-cookie'], undefined, 'frische Session: kein neues Cookie');

  // Zwei Tage alt (läuft in 5 Tagen ab): fällig zum Verlängern
  const token = decodeURIComponent(cookie.split('=')[1]).split('.')[0];
  const day = 24 * 60 * 60_000;
  server.app.db.prepare('UPDATE session SET expiresAt = ?, updatedAt = ? WHERE token = ?')
    .run(new Date(Date.now() + 5 * day).toISOString(), new Date(Date.now() - 2 * day).toISOString(), token);
  const aged = await request(server.port, 'GET', '/api/modules/901', { headers: { Cookie: cookie } });
  assert.equal(aged.status, 200);
  assert.match(String(aged.headers['set-cookie']), /session_token=[^;]+;.*Max-Age=604800/);
  const row = server.app.db.prepare('SELECT expiresAt FROM session WHERE token = ?').get(token);
  assert.ok(new Date(String(row?.expiresAt)).getTime() > Date.now() + 6.9 * day, 'Session in der Datenbank verlängert');
  assert.equal((await session(cookiesFrom(aged.headers, cookie))).user?.isGuest, true, 'das neue Cookie gilt');
});

// Anmelden mit Passwort (seit 13.12.2026 der Weg auf der Anmeldeseite): jede Adresse
/**
 * @param {'sign-up' | 'sign-in'} kind
 * @param {Record<string, unknown>} body
 * @param {string} [cookie]
 */
const passwordRequest = (kind, body, cookie) => request(server.port, 'POST', `/api/auth/${kind}/email`, {
  headers: sameOrigin(cookie), body: JSON.stringify(body),
});

test('Passwort: Konto mit beliebiger Adresse erstellen, Antwort ohne Token, Passwort nur gehasht, wieder anmelden', async () => {
  const email = 'lea.beispiel@gmail.com';
  const created = await passwordRequest('sign-up', { email, password: 'geheim-und-lang', name: 'lea.beispiel' });
  assert.equal(created.status, 200, created.text);
  assert.deepEqual(created.json, { ok: true });
  const cookie = cookiesFrom(created.headers);
  assert.match(cookie, /session_token=/);
  assert.match(String(created.headers['set-cookie']), /HttpOnly/i);
  assert.deepEqual((await session(cookie)).user, { isGuest: false, email });

  const stored = server.app.db.prepare('SELECT a.password FROM account a JOIN "user" u ON u.id = a.userId WHERE u.email = ?').get(email);
  assert.ok(stored?.password, 'Passwort gespeichert');
  assert.ok(!String(stored.password).includes('geheim-und-lang'), 'Passwort nicht im Klartext');

  const wrong = await passwordRequest('sign-in', { email, password: 'falsch-falsch' });
  assert.equal(wrong.status, 401, wrong.text);
  assert.equal(wrong.json?.code, 'INVALID_EMAIL_OR_PASSWORD');

  const signedIn = await passwordRequest('sign-in', { email, password: 'geheim-und-lang' });
  assert.equal(signedIn.status, 200, signedIn.text);
  assert.deepEqual(signedIn.json, { ok: true });
  assert.deepEqual((await session(cookiesFrom(signedIn.headers))).user, { isGuest: false, email });

  const twice = await passwordRequest('sign-up', { email, password: 'anderes-passwort', name: 'x' });
  assert.equal(twice.status, 422, twice.text);
  assert.match(String(twice.json?.code), /^USER_ALREADY_EXISTS/);
});

test('Passwort: ungültige Adressen, nicht normalisierte Adressen und zu kurze Passwörter werden abgelehnt', async () => {
  for (const email of ['max', 'max@gmail', 'max..muster@gmail.com', 'mäx@gmail.com', 'a@b@gmail.com', ' max@gmail.com', 'Max@Gmail.com']) {
    const res = await passwordRequest('sign-up', { email, password: 'geheim-und-lang', name: 'x' });
    assert.equal(res.status, 400, email);
    assert.equal(res.json?.code, 'INVALID_EMAIL', email);
  }
  const short = await passwordRequest('sign-up', { email: 'kurz.passwort@gmail.com', password: 'kurz', name: 'x' });
  assert.equal(short.status, 400, short.text);
  assert.equal(short.json?.code, 'PASSWORD_TOO_SHORT');
  const foreign = await request(server.port, 'POST', '/api/auth/sign-up/email', {
    headers: { 'Content-Type': 'application/json', Origin: 'http://evil.example' },
    body: JSON.stringify({ email: 'csrf.passwort@gmail.com', password: 'geheim-und-lang', name: 'x' }),
  });
  assert.equal(foreign.status, 403);
});

test('Passwort: Gast meldet sich an – der Gast wird zum Konto', async () => {
  const guest = await request(server.port, 'POST', '/api/auth/sign-in/anonymous', { headers: sameOrigin(), body: '{}' });
  const guestCookie = cookiesFrom(guest.headers);
  const guestCount = () => Number(server.app.db.prepare('SELECT count(*) AS n FROM "user" WHERE "isAnonymous" = 1').get()?.n);
  const guestsBefore = guestCount();
  const created = await passwordRequest('sign-up', { email: 'gast.zu.konto@example.ch', password: 'geheim-und-lang', name: 'x' }, guestCookie);
  assert.equal(created.status, 200, created.text);
  const userCookie = cookiesFrom(created.headers, guestCookie);
  assert.deepEqual((await session(userCookie)).user, { isGuest: false, email: 'gast.zu.konto@example.ch' });
  assert.equal(guestCount(), guestsBefore - 1, 'der Gast wurde nach der Übernahme gelöscht');
});
