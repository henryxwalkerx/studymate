// Wächter für Lernfluss, läuft bei jeder Prüfung von StudyMate:
// 1. Der eingefrorene Lernfluss-Code muss byte-gleich zum Stand lernfluss-1.0 sein.
// 2. Von den echten Lerndaten werden nur Grösse und Änderungsdatum gemeldet (fs.stat);
//    die Datei wird nie geöffnet. Änderungen durch das Lernen sind normal.
// 3. Die Lernfluss-API wird mit synthetischen Daten auf einem freien Port geprüft.
//    Die Sollwerte entsprechen dem Verhalten von lernfluss-1.0 (Phase 1, 38 Fälle).
//
// Aufruf: node tools/check-lernfluss.js [--write-manifest]
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { APP_DIR, LERNFLUSS_DIR, REAL_DATA_FILE, assertOutsideRealData } from './lernfluss-paths.js';
import { makeLernflussTestData } from './lernfluss-testdata.js';

const MANIFEST_FILE = path.join(APP_DIR, 'tools', 'lernfluss-manifest.json');
const TOP_LEVEL_FILES = ['server.js', 'package.json', 'README.md', 'start.command'];

/** @returns {string[]} relative Pfade aller Lernfluss-Codedateien, sortiert */
export function listLernflussCodeFiles() {
  const publicDir = path.join(LERNFLUSS_DIR, 'public');
  const publicFiles = fs
    .readdirSync(publicDir, { recursive: true, encoding: 'utf8' })
    .filter((rel) => !rel.split(path.sep).includes('.DS_Store'))
    .filter((rel) => fs.statSync(path.join(publicDir, rel)).isFile())
    .map((rel) => path.posix.join('public', rel.split(path.sep).join('/')));
  return [...TOP_LEVEL_FILES, ...publicFiles].sort();
}

/** @param {string} rel */
function hashFile(rel) {
  return createHash('sha256').update(fs.readFileSync(path.join(LERNFLUSS_DIR, rel))).digest('hex');
}

/** @returns {Record<string, string>} */
function currentHashes() {
  return Object.fromEntries(listLernflussCodeFiles().map((rel) => [rel, hashFile(rel)]));
}

/**
 * Vergleicht den Lernfluss-Code mit dem Manifest.
 * @returns {string[]} Abweichungen (leer = unverändert)
 */
function compareWithManifest() {
  /** @type {{ files: Record<string, string> }} */
  const manifest = JSON.parse(fs.readFileSync(MANIFEST_FILE, 'utf8'));
  const now = currentHashes();
  const problems = [];
  for (const [rel, hash] of Object.entries(manifest.files)) {
    if (!(rel in now)) problems.push(`fehlt: ${rel}`);
    else if (now[rel] !== hash) problems.push(`geändert: ${rel}`);
  }
  for (const rel of Object.keys(now)) {
    if (!(rel in manifest.files)) problems.push(`neu: ${rel}`);
  }
  return problems;
}

/** Meldet Grösse und Datum der echten Daten, ohne die Datei zu öffnen. */
function describeRealData() {
  try {
    const stat = fs.statSync(REAL_DATA_FILE);
    return `${stat.size} Byte, geändert ${stat.mtime.toLocaleString('de-CH')} (nur Metadaten gelesen)`;
  } catch {
    return 'nicht vorhanden';
  }
}

/** @returns {Promise<number>} ein freier Port auf 127.0.0.1 */
function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      const port = typeof address === 'object' && address ? address.port : 0;
      server.close(() => resolve(port));
    });
  });
}

/**
 * HTTP-Anfrage mit vollem Zugriff auf Pfad und Header (fetch würde beides normalisieren).
 * @param {number} port
 * @param {string} method
 * @param {string} rawPath
 * @param {Record<string, string>} [headers]
 * @param {string | Buffer} [body]
 * @returns {Promise<{ status: number, text: string }>}
 */
function request(port, method, rawPath, headers = {}, body) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, method, path: rawPath, headers }, (res) => {
      /** @type {Buffer[]} */
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, text: Buffer.concat(chunks).toString('utf8') }));
    });
    req.on('error', reject);
    req.setTimeout(10_000, () => req.destroy(new Error(`Zeitüberschreitung bei ${method} ${rawPath}`)));
    if (body !== undefined) req.write(body);
    req.end();
  });
}

/** @param {number} ms */
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * @param {import('node:child_process').ChildProcess} child
 * @param {number} timeoutMs
 * @returns {Promise<number | null>} Exit-Code oder null bei Zeitüberschreitung
 */
function waitForExit(child, timeoutMs) {
  if (child.exitCode !== null) return Promise.resolve(child.exitCode);
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(null), timeoutMs);
    child.once('exit', (code) => {
      clearTimeout(timer);
      resolve(code);
    });
  });
}

/**
 * Startet Lernfluss mit einer synthetischen Datendatei.
 * @param {string} dataFile
 * @param {number} port
 */
function startLernfluss(dataFile, port) {
  assertOutsideRealData(dataFile);
  const child = spawn(process.execPath, [path.join(LERNFLUSS_DIR, 'server.js')], {
    cwd: path.dirname(dataFile),
    env: { ...process.env, LERNFLUSS_DATA: dataFile, PORT: String(port) },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  child.stdout?.on('data', (chunk) => (output += chunk));
  child.stderr?.on('data', (chunk) => (output += chunk));
  return { child, output: () => output };
}

/**
 * @param {number} port
 * @param {number} pid
 */
async function waitUntilReady(port, pid) {
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    try {
      const res = await request(port, 'GET', '/api/ping');
      if (res.status === 200 && JSON.parse(res.text).pid === pid) return;
    } catch {
      // Server startet noch
    }
    await sleep(25);
  }
  throw new Error('Lernfluss ist nicht innerhalb von 10 s bereit geworden');
}

/**
 * Prüft die Lernfluss-API mit synthetischen Daten.
 * @returns {Promise<{ passed: number, failed: string[] }>}
 */
async function checkApi() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lernfluss-check-'));
  const dataFile = path.join(dir, 'sets.json');
  fs.writeFileSync(dataFile, JSON.stringify(makeLernflussTestData(), null, 2));
  const port = await freePort();
  const server = startLernfluss(dataFile, port);
  let passed = 0;
  /** @type {string[]} */
  const failed = [];
  /**
   * @param {string} name
   * @param {boolean} ok
   * @param {string} [detail]
   */
  const check = (name, ok, detail = '') => {
    if (ok) passed++;
    else failed.push(`${name}${detail ? ` (${detail})` : ''}`);
  };
  const json = { 'Content-Type': 'application/json' };
  /** @param {string} text */
  const parse = (text) => {
    try {
      return JSON.parse(text);
    } catch {
      return null;
    }
  };

  try {
    await waitUntilReady(port, server.child.pid ?? -1);

    let res = await request(port, 'GET', '/api/ping');
    check('GET /api/ping → 200', res.status === 200 && parse(res.text)?.app === 'lernfluss', `${res.status}`);
    res = await request(port, 'GET', '/api/sets');
    check('GET /api/sets → 2 Sets', res.status === 200 && parse(res.text)?.length === 2, `${res.status}`);

    res = await request(port, 'POST', '/api/sets', json, JSON.stringify({
      title: 'API-Test', description: 'x',
      cards: [{ term: 'ARP', definition: 'IP zu MAC' }, { term: 'ICMP', definition: 'ping' }],
    }));
    const created = parse(res.text);
    const id = String(created?.id ?? '');
    check('POST /api/sets (JSON) → 201', res.status === 201 && id !== '', `${res.status}`);
    res = await request(port, 'GET', `/api/sets/${id}`);
    const before = parse(res.text);
    check('GET /api/sets/:id → 200', res.status === 200, `${res.status}`);

    await sleep(5);
    res = await request(port, 'PUT', `/api/sets/${id}`, json, JSON.stringify({ title: 'API-Test umbenannt' }));
    const renamed = parse(res.text);
    check('PUT Titel → 200, updatedAt neu', res.status === 200 && renamed?.title === 'API-Test umbenannt'
      && renamed?.updatedAt > before?.updatedAt, `${res.status}`);
    res = await request(port, 'PUT', `/api/sets/${id}`, json, JSON.stringify({ progress: { a: 2, b: 7, c: '1' } }));
    const progressed = parse(res.text);
    check('PUT nur Fortschritt → 200, updatedAt bleibt, Stufe 7 verworfen, "1" → 1',
      res.status === 200 && progressed?.updatedAt === renamed?.updatedAt
        && progressed?.progress?.b === undefined && progressed?.progress?.c === 1,
      `${res.status} ${JSON.stringify(progressed?.progress)}`);

    const wrongTypes = /** @type {Array<[string, string, Record<string, string>, string]>} */ ([
      ['PUT text/plain → 415', 'PUT', { 'Content-Type': 'text/plain' }, `/api/sets/${id}`],
      ['POST text/plain → 415', 'POST', { 'Content-Type': 'text/plain' }, '/api/sets'],
      ['POST form-urlencoded → 415', 'POST', { 'Content-Type': 'application/x-www-form-urlencoded' }, '/api/sets'],
      ['POST ohne Content-Type → 415', 'POST', {}, '/api/sets'],
    ]);
    for (const [name, method, headers, target] of wrongTypes) {
      res = await request(port, method, target, headers, '{"title":"x"}');
      check(name, res.status === 415, `${res.status}`);
    }

    const foreign = /** @type {Array<[string, string, string, Record<string, string>]>} */ ([
      ['POST fremde Origin → 403', 'POST', '/api/sets', { ...json, Origin: 'http://evil.example' }],
      ['POST Origin null → 403', 'POST', '/api/sets', { ...json, Origin: 'null' }],
      ['POST Sec-Fetch-Site cross-site → 403', 'POST', '/api/sets', { ...json, 'Sec-Fetch-Site': 'cross-site' }],
      ['POST Origin localhost anderer Port → 403', 'POST', '/api/sets', { ...json, Origin: `http://localhost:${port + 1}` }],
      ['DELETE fremde Origin → 403', 'DELETE', `/api/sets/${id}`, { Origin: 'http://evil.example' }],
      ['GET falscher Host → 403', 'GET', '/api/sets', { Host: 'evil.example' }],
      ['GET / falscher Host (DNS-Rebinding) → 403', 'GET', '/', { Host: `evil.example:${port}` }],
      ['GET Host = LAN-IP → 403', 'GET', '/api/sets', { Host: `192.168.1.10:${port}` }],
    ]);
    for (const [name, method, target, headers] of foreign) {
      res = await request(port, method, target, headers, method === 'POST' ? '{"title":"x"}' : undefined);
      check(name, res.status === 403, `${res.status}`);
    }
    res = await request(port, 'GET', '/api/sets', { Host: `localhost:${port}` });
    check('GET Host = localhost → 200', res.status === 200, `${res.status}`);

    res = await request(port, 'POST', '/api/sets',
      { ...json, Origin: `http://localhost:${port}`, 'Sec-Fetch-Site': 'same-origin' }, '{"title":"Origin-Test"}');
    const ownId = String(parse(res.text)?.id ?? '');
    check('POST eigene Origin localhost → 201', res.status === 201, `${res.status}`);
    res = await request(port, 'DELETE', `/api/sets/${ownId}`, { Origin: `http://127.0.0.1:${port}` });
    check('DELETE eigene Origin 127.0.0.1 → 204', res.status === 204, `${res.status}`);

    res = await request(port, 'POST', '/api/sets', json, '{"title":');
    check('POST ungültiges JSON → 400', res.status === 400, `${res.status}`);
    res = await request(port, 'POST', '/api/sets', json, '{"cards":"nope"}');
    check('POST cards kein Array → 400', res.status === 400, `${res.status}`);
    res = await request(port, 'POST', '/api/sets', json, '[1,2]');
    check('POST Array statt Objekt → 400', res.status === 400, `${res.status}`);
    res = await request(port, 'POST', '/api/sets', json, Buffer.alloc(11_000_000, 'a'));
    check('POST über 10 MB → 413', res.status === 413, `${res.status}`);

    res = await request(port, 'PATCH', '/api/sets', json, '{}');
    check('PATCH /api/sets → 405', res.status === 405, `${res.status}`);
    res = await request(port, 'GET', '/api/unknown');
    check('GET /api/unknown → 404', res.status === 404, `${res.status}`);
    res = await request(port, 'GET', '/api/sets/a/b/c');
    check('GET /api/sets/a/b/c → 404', res.status === 404, `${res.status}`);
    res = await request(port, 'GET', '/api/sets/%E0%A4%A');
    check('GET kaputte URI-Kodierung → 400', res.status === 400, `${res.status}`);

    // Pfad-Traversal: Es darf nie eine Datei ausserhalb von public/ herauskommen.
    // Heutiges Verhalten (lernfluss-1.0): 404 bzw. 403, je nach Kodierung.
    res = await request(port, 'GET', '/%2e%2e/server.js');
    check('Traversal /%2e%2e/server.js → 404', res.status === 404, `${res.status}`);
    res = await request(port, 'GET', '/..%2fserver.js');
    check('Traversal /..%2fserver.js → 403', res.status === 403, `${res.status}`);
    res = await request(port, 'GET', '/../data/sets.json');
    check('Traversal /../data/sets.json → 404', res.status === 404, `${res.status}`);
    res = await request(port, 'GET', '/nope.html');
    check('GET /nope.html → 404', res.status === 404, `${res.status}`);
    res = await request(port, 'GET', '/');
    check('GET / → 200 (index.html)', res.status === 200 && res.text.includes('<html'), `${res.status}`);

    res = await request(port, 'DELETE', `/api/sets/${id}`);
    check('DELETE ohne Content-Type → 204', res.status === 204, `${res.status}`);
    res = await request(port, 'GET', `/api/sets/${id}`);
    check('GET gelöschtes Set → 404', res.status === 404, `${res.status}`);
    res = await request(port, 'DELETE', `/api/sets/${id}`);
    check('DELETE gelöschtes Set nochmal → 404', res.status === 404, `${res.status}`);
    res = await request(port, 'GET', '/api/sets');
    check('GET /api/sets wieder 2 Sets', res.status === 200 && parse(res.text)?.length === 2, `${res.status}`);

    // Ein zweiter Server auf derselben Datendatei muss sich sofort verabschieden.
    const secondPort = await freePort();
    const second = startLernfluss(dataFile, secondPort);
    const secondExit = await waitForExit(second.child, 5_000);
    if (secondExit === null) second.child.kill('SIGKILL');
    check('Zweiter Server auf derselben Datei beendet sich mit 0', secondExit === 0
      && second.output().includes('läuft bereits'), `exit=${secondExit}`);
  } finally {
    server.child.kill('SIGTERM');
    const exit = await waitForExit(server.child, 5_000);
    if (exit === null) server.child.kill('SIGKILL');
    const lockLeft = fs.existsSync(path.join(dir, '.sets.json.lock'));
    check('SIGTERM beendet den Server und entfernt die Sperrdatei', exit !== null && !lockLeft,
      `exit=${exit} lock=${lockLeft}`);
    fs.rmSync(dir, { recursive: true, force: true });
  }
  return { passed, failed };
}

async function main() {
  if (process.argv.includes('--write-manifest')) {
    const manifest = { createdFrom: 'lernfluss-1.0', files: currentHashes() };
    fs.writeFileSync(MANIFEST_FILE, `${JSON.stringify(manifest, null, 2)}\n`);
    console.log(`Manifest geschrieben: ${Object.keys(manifest.files).length} Dateien`);
    return;
  }

  let ok = true;
  const problems = compareWithManifest();
  if (problems.length === 0) {
    console.log(`✓ Lernfluss-Code unverändert (${listLernflussCodeFiles().length} Dateien)`);
  } else {
    ok = false;
    console.log(`✗ Lernfluss-Code verändert:\n  ${problems.join('\n  ')}`);
  }

  console.log(`ℹ Echte Lerndaten: ${describeRealData()}`);

  const api = await checkApi();
  if (api.failed.length === 0) {
    console.log(`✓ Lernfluss-API mit Testdaten: ${api.passed} von ${api.passed} Fällen wie erwartet`);
  } else {
    ok = false;
    console.log(`✗ Lernfluss-API: ${api.failed.length} von ${api.passed + api.failed.length} Fällen abweichend:\n  ${api.failed.join('\n  ')}`);
  }

  if (!ok) process.exitCode = 1;
}

await main();
