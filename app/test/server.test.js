import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { DEFAULT_PORT, readConfig } from '../server/config.js';
import { resolveStatic } from '../server.js';
import { request as rawRequest, startTestServer } from './helpers/test-server.js';

/** @type {Awaited<ReturnType<typeof startTestServer>>} */
let server;
let port = 0;

before(async () => {
  server = await startTestServer();
  port = server.port;
});

after(() => server.stop());

/**
 * @param {string} method
 * @param {string} rawPath
 * @param {Record<string, string>} [headers]
 */
const request = (method, rawPath, headers = {}) => rawRequest(port, method, rawPath, { headers });

test('GET / liefert die App mit strengen Sicherheits-Headern', async () => {
  const res = await request('GET', '/');
  assert.equal(res.status, 200);
  assert.match(String(res.headers['content-type']), /^text\/html/);
  assert.match(res.text, /<main id="app">/);
  const csp = String(res.headers['content-security-policy']);
  assert.match(csp, /script-src 'self'/);
  assert.doesNotMatch(csp, /unsafe-inline|unsafe-eval/);
  assert.match(csp, /frame-ancestors 'none'/);
  assert.match(csp, /require-trusted-types-for 'script'/);
  assert.equal(res.headers['x-content-type-options'], 'nosniff');
  assert.equal(res.headers['referrer-policy'], 'no-referrer');
  assert.equal(res.headers['cache-control'], 'no-store');
});

test('HEAD / antwortet ohne Inhalt', async () => {
  const res = await request('HEAD', '/');
  assert.equal(res.status, 200);
  assert.equal(res.text, '');
});

test('App-Seiten liefern 200', async () => {
  for (const target of ['/', '/login', '/login?next=%2F', '/login/confirm', '/module/123', '/module/123/practice', '/module/123/practice?objective=2']) {
    assert.equal((await request('GET', target)).status, 200, target);
  }
});

test('Unbekannte Seiten bekommen eine echte 404 (kein Soft-404)', async () => {
  for (const target of ['/does-not-exist', '/module/M123', '/module/0123', '/module/12', '/login/', '/LOGIN',
    '/module/123/practice/', '/module/123/Practice', '/module/M123/practice', '/module/123/practise']) {
    const res = await request('GET', target);
    assert.equal(res.status, 404, target);
    assert.match(res.text, /<main id="app">/, target);
  }
});

test('Statische Dateien aus public/ und shared/ mit passendem Typ', async () => {
  const js = await request('GET', '/js/main.js');
  assert.equal(js.status, 200);
  assert.match(String(js.headers['content-type']), /^text\/javascript/);
  const shared = await request('GET', '/shared/modules.js');
  assert.equal(shared.status, 200);
  assert.match(shared.text, /parseModuleInput/);
  const css = await request('GET', '/css/base.css');
  assert.match(String(css.headers['content-type']), /^text\/css/);
  const missing = await request('GET', '/js/missing.js');
  assert.equal(missing.status, 404);
  assert.match(String(missing.headers['content-type']), /^text\/plain/);
});

test('Pfad-Traversal gibt nie Dateien ausserhalb von public/ und shared/ heraus', async () => {
  const attempts = ['/..%2fserver.js', '/%2e%2e/server.js', '/shared/..%2fserver.js', '/shared/../server.js',
    '/../package.json', '/..%2f..%2fdata%2fsets.json', '/shared/%2e%2e%2fserver.js', '/.%2e/server.js'];
  for (const target of attempts) {
    const res = await request('GET', target);
    assert.ok([400, 403, 404].includes(res.status), `${target} → ${res.status}`);
    assert.doesNotMatch(res.text, /handleRequest|"devDependencies"/, target);
  }
});

test('Kaputte Kodierung und Steuerzeichen ergeben 400', async () => {
  assert.equal((await request('GET', '/%E0%A4%A')).status, 400);
  assert.equal((await request('GET', '/a%00b')).status, 400);
});

test('Fremder Host-Header (DNS-Rebinding) ergibt 403', async () => {
  for (const host of ['evil.example', `evil.example:${port}`, `192.168.1.10:${port}`]) {
    const res = await request('GET', '/', { Host: host });
    assert.equal(res.status, 403, host);
  }
});

test('Nur eine Adresse: localhost und [::1] leiten auf 127.0.0.1 um, Schreiben dort wird abgelehnt', async () => {
  for (const host of [`localhost:${port}`, `[::1]:${port}`, `LOCALHOST:${port}`]) {
    const res = await request('GET', '/login?x=1', { Host: host });
    assert.equal(res.status, 308, host);
    assert.equal(res.headers.location, `http://127.0.0.1:${port}/login?x=1`, host);
  }
  const write = await request('POST', '/api/auth/sign-out', { Host: `localhost:${port}`, Origin: `http://localhost:${port}` });
  assert.equal(write.status, 403);
});

test('Ungültige Anfrageziele ergeben 400 statt 500', async () => {
  for (const target of ['http://[', '//']) {
    const res = await request('GET', target);
    assert.ok([400, 404].includes(res.status), `${target} → ${res.status}`);
  }
});

test('Symlinks in public/ und shared/ werden nicht verfolgt', () => {
  const dir = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'studymate-static-'));
  try {
    const publicDir = path.join(dir, 'public');
    const sharedDir = path.join(dir, 'shared');
    fs.mkdirSync(publicDir);
    fs.mkdirSync(sharedDir);
    fs.writeFileSync(path.join(dir, 'geheim.js'), 'geheim');
    fs.writeFileSync(path.join(publicDir, 'ok.js'), 'ok');
    fs.symlinkSync(path.join(dir, 'geheim.js'), path.join(publicDir, 'link.js'));
    fs.symlinkSync(dir, path.join(sharedDir, 'ordner'));
    const roots = { publicDir, sharedDir };
    assert.equal(resolveStatic('/ok.js', roots), path.join(publicDir, 'ok.js'));
    assert.equal(resolveStatic('/link.js', roots), 'forbidden');
    assert.equal(resolveStatic('/shared/ordner/geheim.js', roots), 'forbidden');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Andere Methoden als GET und HEAD ergeben 405 (Seiten)', async () => {
  const res = await request('POST', '/');
  assert.equal(res.status, 405);
  assert.equal(res.headers.allow, 'GET, HEAD');
});

test('readConfig: Standardport, keine Lernfluss-Ports, nur Loopback', () => {
  const defaults = readConfig({});
  assert.equal(defaults.port, DEFAULT_PORT);
  assert.equal(defaults.host, '127.0.0.1');
  assert.equal(defaults.mode, 'development');
  assert.equal(readConfig({ STUDYMATE_MODE: 'production' }).mode, 'production');
  assert.equal(readConfig({ STUDYMATE_PORT: '0' }).port, 0);
  for (const bad of ['3000', '3005', '3010', 'abc', '70000', '-1', '1.5']) {
    assert.throws(() => readConfig({ STUDYMATE_PORT: bad }), Error, bad);
  }
  assert.throws(() => readConfig({ STUDYMATE_HOST: '0.0.0.0' }));
  assert.equal(readConfig({ STUDYMATE_HOST: '::1' }).host, '::1');
});
