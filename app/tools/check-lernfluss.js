// Wächter für Lernfluss, läuft bei jeder Prüfung von StudyMate:
// 1. Der eingefrorene Lernfluss-Code muss byte-gleich zum Tag lernfluss-1.0 sein
//    (Prüfsummen und Ausführbar-Bit). Weicht er ab, startet der Wächter Lernfluss gar nicht.
// 2. Von den echten Lerndaten werden nur Grösse und Änderungsdatum gemeldet (fs.stat);
//    die Datei wird nie geöffnet. Änderungen durch das Lernen sind normal.
// 3. Die Lernfluss-API wird mit synthetischen Daten auf einem freien Port geprüft,
//    inklusive Neustart auf derselben Datei (gehen Daten verloren?).
//
// Aufruf: node tools/check-lernfluss.js            (prüfen)
//         node tools/check-lernfluss.js --write-manifest   (nur aus dem Tag lernfluss-1.0)
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import { REAL_DATA_FILE } from './lernfluss-paths.js';
import { compareWithManifest, readCurrentCode, writeManifestFromTag } from './lernfluss-manifest.js';
import { spawnLernfluss, startLernflussWithTestData, waitForDataFile } from './lernfluss-test-server.js';

/** Laufende Testserver und Temp-Ordner, damit ein Abbruch (Ctrl+C) aufräumen kann */
const running = { children: new Set(), dirs: new Set() };

for (const signal of /** @type {const} */ (['SIGINT', 'SIGTERM', 'SIGHUP'])) {
  process.on(signal, () => {
    for (const child of running.children) /** @type {import('node:child_process').ChildProcess} */ (child).kill('SIGTERM');
    for (const dir of running.dirs) fs.rmSync(/** @type {string} */ (dir), { recursive: true, force: true });
    process.exit(130);
  });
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
 * @returns {Promise<{ status: number, type: string, text: string }>}
 */
function request(port, method, rawPath, headers = {}, body) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, method, path: rawPath, headers }, (res) => {
      /** @type {Buffer[]} */
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('end', () => resolve({
        status: res.statusCode ?? 0,
        type: String(res.headers['content-type'] ?? ''),
        text: Buffer.concat(chunks).toString('utf8'),
      }));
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
 * Beendet einen Testserver mit SIGTERM und meldet, ob er die Sperrdatei aufgeräumt hat.
 * @param {import('node:child_process').ChildProcess} child
 * @param {string} dataFile
 */
async function stopServer(child, dataFile) {
  child.kill('SIGTERM');
  const exit = await waitForExit(child, 5_000);
  if (exit === null) child.kill('SIGKILL');
  running.children.delete(child);
  const lock = path.join(path.dirname(dataFile), `.${path.basename(dataFile)}.lock`);
  return { exit, lockLeft: fs.existsSync(lock) };
}

/** @param {string} text */
function parse(text) {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

/**
 * Prüft die Lernfluss-API mit synthetischen Daten. Sollwerte = Verhalten von lernfluss-1.0.
 * @returns {Promise<{ passed: number, failed: string[] }>}
 */
async function checkApi() {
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

  const port = await freePort();
  const server = await startLernflussWithTestData(port);
  running.children.add(server.child);
  running.dirs.add(server.dir);
  let current = server.child;

  try {
    let res = await request(port, 'GET', '/api/ping');
    check('GET /api/ping → 200', res.status === 200 && parse(res.text)?.app === 'lernfluss', `${res.status}`);
    res = await request(port, 'GET', '/api/sets');
    check('GET /api/sets → 2 Sets', res.status === 200 && parse(res.text)?.length === 2, `${res.status}`);

    res = await request(port, 'POST', '/api/sets', json, JSON.stringify({
      title: 'API-Test', description: 'x',
      cards: [{ term: 'ARP', definition: 'IP zu MAC' }, { term: 'ICMP', definition: 'ping' }],
    }));
    const id = String(parse(res.text)?.id ?? '');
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
      ['PUT fremde Origin → 403', 'PUT', `/api/sets/${id}`, { ...json, Origin: 'http://evil.example' }],
      ['POST Origin null → 403', 'POST', '/api/sets', { ...json, Origin: 'null' }],
      ['POST Sec-Fetch-Site cross-site → 403', 'POST', '/api/sets', { ...json, 'Sec-Fetch-Site': 'cross-site' }],
      ['POST Origin localhost anderer Port → 403', 'POST', '/api/sets', { ...json, Origin: `http://localhost:${port + 1}` }],
      ['DELETE fremde Origin → 403', 'DELETE', `/api/sets/${id}`, { Origin: 'http://evil.example' }],
      ['GET falscher Host → 403', 'GET', '/api/sets', { Host: 'evil.example' }],
      ['GET / falscher Host (DNS-Rebinding) → 403', 'GET', '/', { Host: `evil.example:${port}` }],
      ['GET Host = LAN-IP → 403', 'GET', '/api/sets', { Host: `192.168.1.10:${port}` }],
    ]);
    for (const [name, method, target, headers] of foreign) {
      res = await request(port, method, target, headers, method === 'GET' || method === 'DELETE' ? undefined : '{"title":"x"}');
      check(name, res.status === 403, `${res.status}`);
    }
    res = await request(port, 'GET', `/api/sets/${id}`);
    check('Fremde Anfragen haben nichts verändert', parse(res.text)?.title === 'API-Test umbenannt', res.text.slice(0, 60));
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
    // Verhalten von lernfluss-1.0: 404 bzw. 403, je nach Kodierung.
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
    res = await request(port, 'GET', '/js/main.js');
    check('GET /js/main.js → text/javascript', res.status === 200 && res.type.startsWith('text/javascript'), res.type);
    res = await request(port, 'GET', '/css/base.css');
    check('GET /css/base.css → text/css', res.status === 200 && res.type.startsWith('text/css'), res.type);

    res = await request(port, 'DELETE', `/api/sets/${id}`);
    check('DELETE ohne Content-Type → 204', res.status === 204, `${res.status}`);
    res = await request(port, 'GET', `/api/sets/${id}`);
    check('GET gelöschtes Set → 404', res.status === 404, `${res.status}`);
    res = await request(port, 'DELETE', `/api/sets/${id}`);
    check('DELETE gelöschtes Set nochmal → 404', res.status === 404, `${res.status}`);

    // Ein zweiter Server auf derselben Datendatei muss sich sofort verabschieden.
    const secondPort = await freePort();
    const second = spawnLernfluss(server.dataFile, secondPort);
    running.children.add(second.child);
    const secondExit = await waitForExit(second.child, 5_000);
    if (secondExit === null) second.child.kill('SIGKILL');
    running.children.delete(second.child);
    check('Zweiter Server auf derselben Datei beendet sich mit 0', secondExit === 0
      && second.output().includes('läuft bereits'), `exit=${secondExit}`);

    // Gespeichertes muss einen Neustart überstehen.
    res = await request(port, 'POST', '/api/sets', json, JSON.stringify({
      title: 'Persistenz', description: 'Neustart-Test',
      cards: [{ term: 'TCP', definition: 'verbindungsorientiert' }, { term: 'UDP', definition: 'verbindungslos' }],
    }));
    const kept = parse(res.text);
    const firstCard = String(kept?.cards?.[0]?.id ?? '');
    res = await request(port, 'PUT', `/api/sets/${kept?.id}`, json, JSON.stringify({ progress: { [firstCard]: 2 } }));
    check('Set für den Neustart-Test angelegt', res.status === 200, `${res.status}`);

    const stopped = await stopServer(current, server.dataFile);
    check('SIGTERM beendet den Server und entfernt die Sperrdatei', stopped.exit !== null && !stopped.lockLeft,
      `exit=${stopped.exit} lock=${stopped.lockLeft}`);

    const restartPort = await freePort();
    const restarted = spawnLernfluss(server.dataFile, restartPort);
    running.children.add(restarted.child);
    current = restarted.child;
    await waitForDataFile(restarted, server.dataFile);
    res = await request(restartPort, 'GET', `/api/sets/${kept?.id}`);
    const reloaded = parse(res.text);
    check('Nach dem Neustart sind Set, Karten und Fortschritt unverändert', res.status === 200
      && reloaded?.title === 'Persistenz'
      && JSON.stringify(reloaded?.cards?.map((/** @type {{ term: string, definition: string }} */ c) => [c.term, c.definition]))
        === JSON.stringify([['TCP', 'verbindungsorientiert'], ['UDP', 'verbindungslos']])
      && reloaded?.progress?.[firstCard] === 2, `${res.status}`);
    res = await request(restartPort, 'GET', '/api/sets');
    check('Nach dem Neustart: 3 Sets', parse(res.text)?.length === 3, `${parse(res.text)?.length}`);
  } finally {
    await stopServer(current, server.dataFile);
    fs.rmSync(server.dir, { recursive: true, force: true });
    running.dirs.delete(server.dir);
  }
  return { passed, failed };
}

async function main() {
  if (process.argv.includes('--write-manifest')) {
    const manifest = writeManifestFromTag();
    console.log(`Manifest aus ${manifest.tag} (${manifest.commit.slice(0, 7)}) geschrieben: ${Object.keys(manifest.files).length} Dateien`);
    return;
  }

  const problems = compareWithManifest();
  if (problems.length > 0) {
    console.log(`✗ Lernfluss-Code verändert, der Wächter startet Lernfluss deshalb nicht:\n  ${problems.join('\n  ')}`);
    process.exitCode = 1;
    return;
  }
  console.log(`✓ Lernfluss-Code unverändert (${Object.keys(readCurrentCode().entries).length} Dateien)`);
  console.log(`ℹ Echte Lerndaten: ${describeRealData()}`);

  const api = await checkApi();
  const total = api.passed + api.failed.length;
  if (api.failed.length === 0) {
    console.log(`✓ Lernfluss-API mit Testdaten: ${total} von ${total} Fällen wie erwartet`);
  } else {
    console.log(`✗ Lernfluss-API: ${api.failed.length} von ${total} Fällen abweichend:\n  ${api.failed.join('\n  ')}`);
    process.exitCode = 1;
  }
}

await main();
