// Riegel und Limits der Anmeldung über die echte HTTP-Schnittstelle: Login-CSRF, Origin, Body-Grenzen,
// Limit pro Adresse, Session-Token nie im Body, Logs ohne Steuerzeichen. Eigene Datei, damit das
// IP-Limit (60 Anfragen pro Minute) nicht mit den Ablauf-Tests in auth.test.js zusammenzählt.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { cleanupExpiredLinks } from '../server/guests.js';
import { safeLogText } from '../server/log-safe.js';
import { authClient, captureConsole } from './helpers/auth-client.js';
import { FAILING_MAIL_PREFIX, cookiesFrom, request, startTestServer } from './helpers/test-server.js';

/** @type {Awaited<ReturnType<typeof startTestServer>>} */
let server;

before(async () => {
  server = await startTestServer();
});

after(() => server.stop());

const { sameOrigin, requestLink, lastToken, verify, userCount, session } = authClient(() => server);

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

test('Session-Token nie im Body: verify nur mit callbackURL, get-session und list-sessions gesperrt, Gast ohne Token', async () => {
  assert.equal((await requestLink('no.json.token@stu.gbchur.ch')).status, 200);
  const token = lastToken();
  const json = await request(server.port, 'GET', `/api/auth/magic-link/verify?token=${token}`, { headers: { 'X-StudyMate-Confirm': '1' } });
  assert.equal(json.status, 403);
  assert.equal(json.json?.code, 'CONFIRMATION_REQUIRED');
  const cookie = cookiesFrom((await verify(token)).headers);
  for (const path of ['/api/auth/get-session', '/api/auth/list-sessions']) {
    const res = await request(server.port, 'GET', path, { headers: { Cookie: cookie } });
    assert.equal(res.status, 404, path);
    assert.doesNotMatch(res.text, /token/i, path);
  }
  const guest = await request(server.port, 'POST', '/api/auth/sign-in/anonymous', { headers: sameOrigin(), body: '{}' });
  assert.equal(guest.status, 200);
  assert.deepEqual(guest.json, { ok: true });
  assert.match(String(guest.headers['set-cookie']), /session_token=/);
  assert.deepEqual((await session(cookiesFrom(guest.headers))).user, { isGuest: true, email: null });
});

test('Gleichzeitige Anfragen: genau 3 Links und genau 3 gespeicherte Links pro Adresse', async () => {
  const email = 'race.test@stu.gbchur.ch';
  const results = await Promise.all(Array.from({ length: 10 }, () => requestLink(email)));
  const statuses = results.map((res) => res.status).sort();
  assert.deepEqual(statuses, [200, 200, 200, 429, 429, 429, 429, 429, 429, 429]);
  assert.equal(server.sent.filter((mail) => mail.email === email).length, 3);
  const stored = server.app.db.prepare("SELECT count(*) AS n FROM verification WHERE value LIKE '%race.test@%'").get();
  assert.equal(Number(stored?.n), 3, 'abgelehnte Links bleiben nicht samt Adresse liegen');
});

test('Versand scheitert: zählt nicht, der Link wird gelöscht, das Terminal bekommt eine entschärfte Zeile', async () => {
  const email = `${FAILING_MAIL_PREFIX}one@stu.gbchur.ch`;
  const lines = await captureConsole(async () => {
    for (let i = 0; i < 4; i++) assert.equal((await requestLink(email)).status, 500, `Versuch ${i + 1}`);
  });
  const stored = server.app.db.prepare("SELECT count(*) AS n FROM verification WHERE value LIKE '%mailer.fails.one@%'").get();
  assert.equal(Number(stored?.n), 0);
  assert.ok(lines.some((line) => line.includes('Testmailer: Versand gescheitert')), lines.join('\n'));
  assert.ok(lines.every((line) => !line.includes('SERVER_ERROR')), 'keine rohe Ausgabe von better-call');
});

test('Terminal: Fehler der Anmeldung ohne Steuerzeichen; absolute Anfrageziele ergeben 400', async () => {
  const C1 = [0x9b, 0x9d, 0x9c, 0x85].map((code) => String.fromCharCode(code)).join('');
  const lines = await captureConsole(async () => {
    const res = await request(server.port, 'POST', '/api/auth/sign-in/magic-link', {
      headers: { Origin: server.origin, 'Content-Type': `text/x-${C1}8;;http://evil.example/${C1}KLICK` },
      body: JSON.stringify({ email: 'c1.test@stu.gbchur.ch' }),
    });
    assert.equal(res.status, 415);
    const absolute = await request(server.port, 'GET', `${server.origin}/api/auth/ok`);
    assert.equal(absolute.status, 400);
  });
  const control = lines.join('\n').split('').filter((char) => char.charCodeAt(0) >= 0x80 && char.charCodeAt(0) <= 0x9f);
  assert.deepEqual(control, []);
});
