// Limits im Netz: Token-Bucket, Fenster, neue Gäste pro IP, Passwort-Versuche pro Adresse und dass
// lokal (ohne öffentliche Adresse) nichts gebremst wird.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  GUESTS_PER_IP, IP_BUCKET, PASSWORD_ATTEMPTS, SESSION_BUCKET, createApiLimits, createBucket, createPasswordLimit,
} from '../server/limits.js';
import { request, startTestServer } from './helpers/test-server.js';

const ORIGIN = 'https://studymate.example';
const ENV = { STUDYMATE_MODE: 'production', STUDYMATE_PUBLIC_URL: ORIGIN, STUDYMATE_PROXY_IP_HEADER: 'cf-connecting-ip' };

test('Bucket: Spitze geht durch, danach nur der Nachschub; Schlüssel sind getrennt', () => {
  let time = 0;
  const bucket = createBucket({ burst: 3, perSecond: 2 }, () => time);
  assert.deepEqual([1, 2, 3, 4].map(() => bucket.take('a')), [true, true, true, false]);
  assert.equal(bucket.take('b'), true);
  time = 500;
  assert.deepEqual([bucket.take('a'), bucket.take('a')], [true, false]);
  time = 3_600_000;
  assert.deepEqual([1, 2, 3, 4].map(() => bucket.take('a')), [true, true, true, false], 'nie mehr als die Spitze');
});

test('API: Limit pro Session und pro IP; erfundene Cookies umgehen das Limit pro IP nicht', () => {
  const limits = createApiLimits(() => 0);
  const call = (/** @type {string} */ ip, /** @type {string} */ token) => limits.allow({ ip, cookie: `x=1; __Secure-better-auth.session_token=${token}`, pathname: '/api/session', method: 'GET' });
  for (let i = 0; i < SESSION_BUCKET.burst; i++) assert.equal(call('1.1.1.1', 'a'), true);
  assert.equal(call('1.1.1.1', 'a'), false);
  assert.equal(call('1.1.1.1', 'b'), true, 'andere Person hinter derselben IP');
  let passed = 0;
  for (let i = 0; i < IP_BUCKET.burst + 10; i++) if (call('2.2.2.2', `erfunden-${i}`)) passed++;
  assert.equal(passed, IP_BUCKET.burst);
});

test('Neue Gäste pro IP: Grenze, nach 24 Stunden wieder', () => {
  let time = 0;
  const limits = createApiLimits(() => time);
  const guest = () => {
    time += 100;
    return limits.allow({ ip: '1.1.1.1', cookie: undefined, pathname: '/api/auth/sign-in/anonymous', method: 'POST' });
  };
  for (let i = 0; i < GUESTS_PER_IP.max; i++) assert.equal(guest(), true);
  assert.equal(guest(), false);
  time += GUESTS_PER_IP.windowMs;
  assert.equal(guest(), true);
});

test('Passwort: eng pro Adresse und IP, weiter über alle IPs, Erfolg setzt zurück', () => {
  let time = 0;
  const limit = createPasswordLimit(() => time);
  for (let i = 0; i < PASSWORD_ATTEMPTS.perIp; i++) assert.equal(limit.begin('a@example.com', 'ip'), true);
  assert.equal(limit.begin('a@example.com', 'ip'), false);
  assert.equal(limit.begin('a@example.com', 'zuhause'), true, 'fremde Fehlversuche sperren das Konto nicht');
  limit.succeeded('a@example.com', 'zuhause');
  let passed = 0;
  for (let i = 0; i < 200; i++) if (limit.begin('a@example.com', `ip-${i}`)) passed++;
  assert.equal(passed, PASSWORD_ATTEMPTS.total - PASSWORD_ATTEMPTS.perIp);
  time = PASSWORD_ATTEMPTS.windowMs;
  assert.equal(limit.begin('a@example.com', 'ip'), true);
});

test('Über HTTP: nach 10 falschen Passwörtern 429, auch mit dem richtigen; andere IP kommt hinein', async () => {
  const server = await startTestServer({ env: ENV });
  try {
    const post = (/** @type {string} */ route, /** @type {unknown} */ body, ip = '203.0.113.7') => request(server.port, 'POST', `/api/auth${route}`, {
      headers: { Host: 'studymate.example', Origin: ORIGIN, 'Content-Type': 'application/json', 'CF-Connecting-IP': ip }, body: JSON.stringify(body),
    });
    const email = 'ziel@example.com';
    const password = 'richtiges-passwort';
    assert.equal((await post('/sign-up/email', { email, password, name: 'z' })).status, 200);
    for (let i = 0; i < 9; i++) assert.equal((await post('/sign-in/email', { email, password: 'falsch-falsch' })).status, 401);
    assert.equal((await post('/sign-in/email', { email, password })).status, 200, 'Erfolg setzt zurück');
    for (let i = 0; i < 10; i++) assert.equal((await post('/sign-in/email', { email, password: 'falsch-falsch' })).status, 401);
    const blocked = await post('/sign-in/email', { email, password });
    assert.deepEqual([blocked.status, blocked.json?.code], [429, 'PASSWORD_RATE_LIMITED']);
    assert.equal((await post('/sign-in/email', { email, password }, '203.0.113.8')).status, 200);

    // Wie die Meldung sagt: Mit einem neuen Passwort geht es sofort weiter
    assert.equal((await post('/request-password-reset', { email })).status, 200);
    const token = new URLSearchParams(new URL(server.resets[0].url).hash.slice(1)).get('token');
    assert.equal((await post('/reset-password', { token, newPassword: 'neues-passwort' })).status, 200);
    assert.equal((await post('/sign-in/email', { email, password: 'neues-passwort' })).status, 200);
  } finally {
    await server.stop();
  }
});

test('Über HTTP: API-Limit nur mit öffentlicher Adresse', async () => {
  const publicServer = await startTestServer({ env: ENV });
  const localServer = await startTestServer();
  try {
    const cookie = '__Secure-better-auth.session_token=erfunden';
    /** @param {number} port @param {Record<string, string>} headers */
    const flood = async (port, headers) => {
      let limited = 0;
      // In Gruppen: 200 Verbindungen auf einmal passen nicht in die Warteschlange von macOS
      for (let i = 0; i < 10; i++) {
        const results = await Promise.all(Array.from({ length: 20 }, () => request(port, 'GET', '/api/session', { headers: { Cookie: cookie, ...headers } })));
        limited += results.filter((res) => res.status === 429).length;
      }
      return limited;
    };
    const limited = await flood(publicServer.port, { Host: 'studymate.example', 'CF-Connecting-IP': '203.0.113.9' });
    assert.ok(limited > 0 && limited <= 200 - SESSION_BUCKET.burst, String(limited));
    assert.equal(await flood(localServer.port, {}), 0);
  } finally {
    await publicServer.stop();
    await localServer.stop();
  }
});
