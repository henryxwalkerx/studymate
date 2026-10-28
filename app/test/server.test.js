import assert from 'node:assert/strict';
import http from 'node:http';
import { after, before, test } from 'node:test';
import { DEFAULT_PORT, readConfig, startServer } from '../server.js';

/** @type {http.Server} */
let server;
let port = 0;

before(async () => {
  server = await startServer({ port: 0, host: '127.0.0.1' });
  const address = server.address();
  port = typeof address === 'object' && address ? address.port : 0;
});

after(() => new Promise((resolve) => server.close(() => resolve(undefined))));

/**
 * Anfrage mit rohem Pfad und frei wählbaren Headern.
 * @param {string} method
 * @param {string} rawPath
 * @param {Record<string, string>} [headers]
 * @returns {Promise<{ status: number, headers: http.IncomingHttpHeaders, text: string }>}
 */
function request(method, rawPath, headers = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, method, path: rawPath, headers }, (res) => {
      /** @type {Buffer[]} */
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, text: Buffer.concat(chunks).toString('utf8') }));
    });
    req.on('error', reject);
    req.end();
  });
}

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
  for (const target of ['/', '/login', '/login?next=%2F']) {
    assert.equal((await request('GET', target)).status, 200, target);
  }
});

test('Unbekannte Seiten bekommen eine echte 404 (kein Soft-404)', async () => {
  for (const target of ['/does-not-exist', '/module/123', '/login/', '/LOGIN']) {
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
  assert.equal((await request('GET', '/', { Host: `localhost:${port}` })).status, 200);
});

test('Andere Methoden als GET und HEAD ergeben 405', async () => {
  const res = await request('POST', '/');
  assert.equal(res.status, 405);
  assert.equal(res.headers.allow, 'GET, HEAD');
});

test('readConfig: Standardport, keine Lernfluss-Ports, nur Loopback', () => {
  assert.deepEqual(readConfig({}), { port: DEFAULT_PORT, host: '127.0.0.1' });
  assert.equal(readConfig({ STUDYMATE_PORT: '0' }).port, 0);
  for (const bad of ['3000', '3005', '3010', 'abc', '70000', '-1', '1.5']) {
    assert.throws(() => readConfig({ STUDYMATE_PORT: bad }), Error, bad);
  }
  assert.throws(() => readConfig({ STUDYMATE_HOST: '0.0.0.0' }));
  assert.equal(readConfig({ STUDYMATE_HOST: '::1' }).host, '::1');
});
