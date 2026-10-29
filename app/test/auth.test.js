// Anmeldung über die echte HTTP-Schnittstelle: Magic Link mit Bestätigungsseite, Domain-Sperre,
// Limits, Gäste, Abmelden und Datensparsamkeit.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { cleanupExpiredLinks, cleanupGuests, moveGuestData } from '../server/guests.js';
import { safeLogText } from '../server/log-safe.js';
import { createDevMailer } from '../server/mailer.js';
import { loadAuthSecret } from '../server/secret.js';
import { cookiesFrom, request, startTestServer } from './helpers/test-server.js';

/** @type {Awaited<ReturnType<typeof startTestServer>>} */
let server;

before(async () => {
  server = await startTestServer();
});

after(() => server.stop());

/** @param {string} [cookie] */
const sameOrigin = (cookie) => ({
  'Content-Type': 'application/json',
  Origin: server.origin,
  ...(cookie ? { Cookie: cookie } : {}),
});

/**
 * @param {string} email
 * @param {string} [cookie]
 */
function requestLink(email, cookie) {
  return request(server.port, 'POST', '/api/auth/sign-in/magic-link', {
    headers: sameOrigin(cookie),
    body: JSON.stringify({ email }),
  });
}

/** Token aus dem zuletzt «verschickten» Link */
function lastToken() {
  const url = new URL(server.sent[server.sent.length - 1].url);
  return new URLSearchParams(url.hash.slice(1)).get('token') ?? '';
}

/**
 * Löst ein Token so ein wie die Bestätigungsseite: eigener Header, Weiterleitung bei Erfolg
 * auf /login/confirm?signed-in=1, bei Fehlern auf /login/confirm?error=…
 * @param {string} token
 * @param {string} [cookie]
 * @param {Record<string, string>} [extraHeaders]
 */
function verify(token, cookie, extraHeaders = {}) {
  const params = new URLSearchParams({ token, callbackURL: '/login/confirm?signed-in=1', errorCallbackURL: '/login/confirm' });
  return request(server.port, 'GET', `/api/auth/magic-link/verify?${params}`, {
    headers: { 'X-StudyMate-Confirm': '1', ...(cookie ? { Cookie: cookie } : {}), ...extraHeaders },
  });
}

/** Anzahl Nutzer (Konten und Gäste) */
const userCount = () => Number(server.app.db.prepare('SELECT count(*) AS n FROM "user"').get()?.n);

/** @param {string} cookie */
async function session(cookie) {
  const res = await request(server.port, 'GET', '/api/session', { headers: { Cookie: cookie } });
  assert.equal(res.status, 200);
  assert.equal(res.headers['cache-control'], 'no-store');
  return res.json;
}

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

test('moveGuestData hängt Zeilen um, lässt Doppelte weg und wirft nie', () => {
  const db = server.app.db;
  db.exec('CREATE TABLE IF NOT EXISTS move_test (user_id TEXT NOT NULL, item TEXT NOT NULL, UNIQUE (user_id, item))');
  db.prepare('INSERT INTO move_test VALUES (?, ?), (?, ?), (?, ?)').run('guest-1', 'a', 'guest-1', 'b', 'user-1', 'b');
  assert.equal(moveGuestData(db, 'guest-1', 'user-1', ['move_test']), true);
  const rows = db.prepare('SELECT user_id, item FROM move_test ORDER BY item').all();
  assert.deepEqual(rows.map((row) => `${row.user_id}:${row.item}`), ['user-1:a', 'user-1:b']);
  assert.equal(moveGuestData(db, 'guest-1', 'user-1', ['table_that_does_not_exist']), false);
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

test('Einlösen nur per fetch der Bestätigungsseite: Navigationen und fremde Seiten bekommen 403, der Link bleibt gültig', async () => {
  assert.equal((await requestLink('csrf.victim@stu.gbchur.ch')).status, 200);
  const token = lastToken();
  const params = new URLSearchParams({ token, callbackURL: '/' });
  // Eine fremde Seite setzt location.href = …/verify?token=<Token des Angreifers>
  const navigation = await request(server.port, 'GET', `/api/auth/magic-link/verify?${params}`, {
    headers: { 'Sec-Fetch-Site': 'cross-site', 'Sec-Fetch-Mode': 'navigate', 'Sec-Fetch-Dest': 'document' },
  });
  assert.equal(navigation.status, 403);
  assert.equal(navigation.json?.code, 'CROSS_SITE_REQUEST');
  assert.equal(navigation.headers['set-cookie'], undefined);
  const withoutHeader = await request(server.port, 'GET', `/api/auth/magic-link/verify?${params}`);
  assert.equal(withoutHeader.status, 403);
  assert.equal(withoutHeader.json?.code, 'CONFIRMATION_REQUIRED');
  for (const site of ['same-site', 'none']) assert.equal((await verify(token, undefined, { 'Sec-Fetch-Site': site })).status, 403, site);

  const ok = await verify(token, undefined, { 'Sec-Fetch-Site': 'same-origin' });
  assert.equal(ok.status, 302);
  assert.match(String(ok.headers['set-cookie']), /session_token=/);
});

test('Riegel vor Better Auth: Origin beim Schreiben, Body höchstens 16 KB, kein chunked, nie im Cache', async () => {
  const before = userCount();
  const noOrigin = await request(server.port, 'POST', '/api/auth/sign-in/anonymous', { headers: { 'Content-Type': 'application/json' }, body: '{}' });
  assert.equal(noOrigin.status, 403);
  assert.equal(noOrigin.json?.code, 'INVALID_ORIGIN');
  assert.equal(noOrigin.headers['cache-control'], 'no-store');
  const foreign = await request(server.port, 'POST', '/api/auth/sign-in/anonymous', {
    headers: { 'Content-Type': 'application/json', Origin: 'http://evil.example' }, body: '{}',
  });
  assert.equal(foreign.status, 403);
  assert.equal(userCount(), before, 'eine fremde Seite zwingt keinen Gast auf');

  // Die Grenze greift schon beim Header, bevor etwas gelesen wird
  const big = await request(server.port, 'POST', '/api/auth/sign-in/magic-link', { headers: { ...sameOrigin(), 'Content-Length': String(200 * 1024 * 1024) } });
  assert.equal(big.status, 413);
  const chunked = await request(server.port, 'POST', '/api/auth/sign-in/magic-link', {
    headers: { ...sameOrigin(), 'Transfer-Encoding': 'chunked' }, body: JSON.stringify({ email: 'chunked.test@stu.gbchur.ch' }),
  });
  assert.equal(chunked.status, 411);
  const ok = await request(server.port, 'GET', '/api/auth/ok');
  assert.equal(ok.headers['cache-control'], 'no-store');
});

test('Limit pro Adresse zählt nur verschickte Links: ungültige oder fremde Anfragen sperren niemanden', async () => {
  const victim = 'lock.victim@stu.gbchur.ch';
  const bodies = [{ email: victim, name: 123 }, { email: victim, metadata: 'x' }, { email: [victim] }, { email: victim, callbackURL: 'https://evil.example/' }];
  for (const body of bodies) {
    const res = await request(server.port, 'POST', '/api/auth/sign-in/magic-link', { headers: sameOrigin(), body: JSON.stringify(body) });
    assert.ok(res.status >= 400, `${JSON.stringify(body)}: ${res.status}`);
  }
  for (let i = 0; i < 3; i++) {
    const res = await request(server.port, 'POST', '/api/auth/sign-in/magic-link', {
      headers: { 'Content-Type': 'application/json', Origin: 'http://evil.example' }, body: JSON.stringify({ email: victim }),
    });
    assert.equal(res.status, 403);
  }
  const sentBefore = server.sent.length;
  for (let i = 0; i < 3; i++) assert.equal((await requestLink(victim)).status, 200, `Link ${i + 1}`);
  assert.equal(server.sent.length, sentBefore + 3);
  const fourth = await requestLink(victim);
  assert.equal(fourth.status, 429);
  assert.equal(fourth.json?.code, 'ADDRESS_RATE_LIMITED');
});

test('Angemeldet: «Continue without signing in» macht aus dem Konto keinen Gast', async () => {
  assert.equal((await requestLink('stays.user@stu.gbchur.ch')).status, 200);
  const cookie = cookiesFrom((await verify(lastToken())).headers);
  const before = userCount();
  const res = await request(server.port, 'POST', '/api/auth/sign-in/anonymous', { headers: sameOrigin(cookie), body: '{}' });
  assert.equal(res.status, 400);
  assert.equal(res.json?.code, 'ALREADY_SIGNED_IN');
  assert.equal(res.headers['set-cookie'], undefined);
  assert.equal(userCount(), before);
  assert.deepEqual((await session(cookie)).user, { isGuest: false, email: 'stays.user@stu.gbchur.ch' });
});

test('Bestätigungsseite: Adresse zum Link abfragen, ohne ihn einzulösen', async () => {
  assert.equal((await requestLink('peek.test@stu.gbchur.ch')).status, 200);
  const token = lastToken();
  /**
   * @param {unknown} value
   * @param {Record<string, string>} [headers]
   */
  const peek = (value, headers = sameOrigin()) => request(server.port, 'POST', '/api/sign-in-link', { headers, body: JSON.stringify({ token: value }) });
  assert.deepEqual((await peek(token)).json, { email: 'peek.test@stu.gbchur.ch' });
  assert.deepEqual((await peek(token)).json, { email: 'peek.test@stu.gbchur.ch' }, 'Abfragen verbraucht nichts');
  for (const value of ['', 'x', token.slice(1), `${token}x`, 'a'.repeat(300), 123, null, [token]]) {
    assert.deepEqual((await peek(value)).json, { email: null }, String(value).slice(0, 40));
  }
  assert.equal((await peek(token, { 'Content-Type': 'application/json' })).status, 403, 'ohne Origin');
  assert.equal((await request(server.port, 'GET', '/api/sign-in-link')).status, 405);

  assert.equal((await verify(token)).status, 302);
  assert.deepEqual((await peek(token)).json, { email: null }, 'nach dem Einlösen');

  assert.equal((await requestLink('peek.expired@stu.gbchur.ch')).status, 200);
  const expired = lastToken();
  server.app.db.prepare("UPDATE verification SET expiresAt = '2000-01-01T00:00:00.000Z' WHERE value LIKE '%peek.expired%'").run();
  assert.deepEqual((await peek(expired)).json, { email: null }, 'abgelaufen');
});

test('Proxy-Header vom Client werden ignoriert (kein Fehler, kein Token im Log)', async () => {
  assert.equal((await requestLink('proxy.test@stu.gbchur.ch')).status, 200);
  const res = await verify(lastToken(), undefined, { 'X-Forwarded-Proto': '1nvalid:', 'X-Forwarded-Host': 'evil example', Forwarded: 'host=evil.example;proto=https' });
  assert.equal(res.status, 302, res.text);
  assert.equal(res.headers.location, `${server.origin}/login/confirm?signed-in=1`);
});

test('cleanupExpiredLinks löscht nur abgelaufene Anmeldelinks', () => {
  const db = server.app.db;
  const now = new Date();
  const at = (/** @type {number} */ offsetMs) => new Date(now.getTime() + offsetMs).toISOString();
  const insert = db.prepare('INSERT INTO verification (id, identifier, value, expiresAt, createdAt, updatedAt) VALUES (?, ?, ?, ?, ?, ?)');
  insert.run('cleanup-old', 'magic-link:cleanup-old', '{}', at(-1000), at(-700_000), at(-700_000));
  insert.run('cleanup-new', 'magic-link:cleanup-new', '{}', at(600_000), at(0), at(0));
  assert.ok(cleanupExpiredLinks(db, now) >= 1);
  const ids = db.prepare("SELECT id FROM verification WHERE id LIKE 'cleanup-%'").all().map((row) => row.id);
  assert.deepEqual(ids, ['cleanup-new']);
});

test('safeLogText: Steuer- und unsichtbare Zeichen werden sichtbar, Tokens ausgeblendet', () => {
  const ESC = String.fromCharCode(27);
  const BEL = String.fromCharCode(7);
  const LINE_SEPARATOR = String.fromCharCode(0x2028);
  const RIGHT_TO_LEFT = String.fromCharCode(0x202e);
  const forged = `x\n\n  Anmeldelink: ${ESC}]8;;https://evil.example/${BEL}http://127.0.0.1:4100/login/confirm#token=geheimesToken${ESC}]8;;${BEL}${LINE_SEPARATOR}${RIGHT_TO_LEFT}`;
  const out = safeLogText(`Invalid callbackURL: ${forged}`);
  const unsafe = [...out].filter((char) => {
    const code = char.charCodeAt(0);
    return code < 0x20 || (code >= 0x7f && code <= 0x9f) || code === 0x2028 || code === 0x202e;
  });
  assert.deepEqual(unsafe, []);
  assert.ok(out.includes(`${String.fromCharCode(92)}u001b]8;;`), out);
  assert.ok(out.includes('#token=…'), out);
  assert.ok(!out.includes('geheimesToken'), out);
  assert.equal(safeLogText(new TypeError('kaputt')), 'TypeError: kaputt');
  assert.equal(safeLogText({ a: 1 }), '{"a":1}');
  assert.equal(safeLogText('/api/auth/x?token=abc&next=1'), '/api/auth/x?token=…&next=1');
});
