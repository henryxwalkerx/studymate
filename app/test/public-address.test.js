// Öffentliche Adresse hinter einem Proxy: Einstellungen, Host und Umleitung, HSTS, sichere Cookies,
// Links auf die öffentliche Adresse, Client-IP nur aus dem Header des eigenen Proxys.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { readConfig } from '../server/config.js';
import { clientIp } from '../server.js';
import { cookiesFrom, request, startTestServer } from './helpers/test-server.js';

const ORIGIN = 'https://studymate.example';
const ENV = { STUDYMATE_MODE: 'production', STUDYMATE_PUBLIC_URL: ORIGIN, STUDYMATE_PROXY_IP_HEADER: 'cf-connecting-ip' };

/** @type {Awaited<ReturnType<typeof startTestServer>>} */
let server;

before(async () => {
  server = await startTestServer({ env: ENV });
});

after(() => server.stop());

/**
 * So kommt eine Anfrage vom Proxy an.
 * @param {string} method
 * @param {string} path
 * @param {Record<string, string>} [headers]
 * @param {unknown} [body]
 */
const viaProxy = (method, path, headers = {}, body = undefined) => request(server.port, method, path, {
  headers: {
    Host: 'studymate.example', 'CF-Connecting-IP': '203.0.113.7', 'X-Forwarded-Proto': 'https', Origin: ORIGIN,
    ...(body === undefined ? {} : { 'Content-Type': 'application/json' }), ...headers,
  },
  ...(body === undefined ? {} : { body: JSON.stringify(body) }),
});

test('readConfig: öffentliche Adresse nur mit https, ohne Pfad, im Betriebsmodus und mit Proxy-Header', () => {
  assert.deepEqual([readConfig({}).publicUrl, readConfig({}).proxyIpHeader], [null, null]);
  const config = readConfig({ ...ENV, STUDYMATE_PUBLIC_URL: `${ORIGIN}/`, STUDYMATE_PROXY_IP_HEADER: 'CF-Connecting-IP' });
  assert.deepEqual([config.publicUrl, config.proxyIpHeader, config.host], [ORIGIN, 'cf-connecting-ip', '127.0.0.1']);
  for (const url of ['http://studymate.example', 'studymate.example', `${ORIGIN}/app`, `${ORIGIN}/?a=1`, 'https://a:b@studymate.example', 'quatsch']) {
    assert.throws(() => readConfig({ ...ENV, STUDYMATE_PUBLIC_URL: url }), /STUDYMATE_PUBLIC_URL/, url);
  }
  assert.throws(() => readConfig({ ...ENV, STUDYMATE_MODE: 'development' }), /STUDYMATE_MODE=production/);
  for (const header of ['', 'x-client-ip']) assert.throws(() => readConfig({ ...ENV, STUDYMATE_PROXY_IP_HEADER: header }), /STUDYMATE_PROXY_IP_HEADER/, header);
  assert.throws(() => readConfig({ STUDYMATE_PROXY_IP_HEADER: 'x-real-ip' }), /nur zusammen/);
});

test('Nur die öffentliche Adresse: lokal leitet dorthin um, fremde Hosts sind verboten, HSTS ist gesetzt', async () => {
  const page = await viaProxy('GET', '/login');
  assert.equal(page.status, 200);
  assert.match(String(page.headers['strict-transport-security']), /^max-age=\d+$/);
  const local = await request(server.port, 'GET', '/login?x=1');
  assert.deepEqual([local.status, local.headers.location], [308, `${ORIGIN}/login?x=1`]);
  assert.equal((await viaProxy('GET', '/login', { Host: 'evil.example' })).status, 403);
  assert.equal((await viaProxy('GET', '/login', { Host: 'studymate.example.evil.example' })).status, 403);
});

test('Konto, sicheres Cookie und Link zum Zurücksetzen laufen über die öffentliche Adresse', async () => {
  const email = 'netz@example.com';
  const signUp = await viaProxy('POST', '/api/auth/sign-up/email', {}, { email, password: 'altes-passwort', name: 'netz' });
  assert.equal(signUp.status, 200, signUp.text);
  assert.match(String(signUp.headers['set-cookie']), /^__Secure-[^;]+;.*Secure/i);
  const session = await viaProxy('GET', '/api/session', { Cookie: cookiesFrom(signUp.headers) });
  assert.deepEqual(session.json.user, { isGuest: false, email });

  assert.equal((await viaProxy('POST', '/api/auth/request-password-reset', {}, { email })).status, 200);
  const link = new URL(server.resets[0].url);
  assert.equal(link.origin + link.pathname, `${ORIGIN}/login/reset`);
  const token = new URLSearchParams(link.hash.slice(1)).get('token');
  assert.equal((await viaProxy('POST', '/api/auth/reset-password', {}, { token, newPassword: 'neues-passwort' })).status, 200);
  assert.equal((await viaProxy('POST', '/api/auth/sign-in/email', {}, { email, password: 'neues-passwort' })).status, 200);

  const foreign = await viaProxy('POST', '/api/auth/sign-in/email', { Origin: 'https://evil.example' }, { email, password: 'neues-passwort' });
  assert.equal(foreign.status, 403);
  const localOrigin = await viaProxy('POST', '/api/auth/sign-in/email', { Origin: `http://127.0.0.1:${server.port}` }, { email, password: 'neues-passwort' });
  assert.equal(localOrigin.status, 403);
});

test('Anmelde-Limit zählt pro Client hinter dem Proxy, nicht für alle zusammen', async () => {
  const attempt = (/** @type {string} */ ip) => viaProxy('POST', '/api/auth/sign-in/email',
    // Ein gefälschter X-Forwarded-For darf das Limit nicht umgehen
    { 'CF-Connecting-IP': ip, 'X-Forwarded-For': `198.51.100.${Math.floor(Math.random() * 250)}` }, { email: 'x', password: 'egal-egal' });
  let last = 0;
  for (let i = 0; i < 61; i++) last = (await attempt('203.0.113.50')).status;
  assert.equal(last, 429);
  assert.equal((await attempt('203.0.113.51')).status, 400, 'andere Adresse ist nicht gesperrt');
});

test('clientIp: letzter Eintrag von X-Forwarded-For; ohne gültige Adresse zählt die Verbindung', () => {
  const req = (/** @type {Record<string, string>} */ headers) => /** @type {import('node:http').IncomingMessage} */ (/** @type {unknown} */ ({ headers, socket: { remoteAddress: '127.0.0.1' } }));
  assert.equal(clientIp(req({ 'x-forwarded-for': '1.2.3.4, 203.0.113.9' }), 'x-forwarded-for'), '203.0.113.9');
  assert.equal(clientIp(req({ 'x-real-ip': '2001:db8::1' }), 'x-real-ip'), '2001:db8::1');
  assert.equal(clientIp(req({ 'x-real-ip': 'quatsch' }), 'x-real-ip'), '127.0.0.1');
  assert.equal(clientIp(req({}), 'x-real-ip'), '127.0.0.1');
  assert.equal(clientIp(req({ 'x-real-ip': '203.0.113.9' }), null), '127.0.0.1');
});
