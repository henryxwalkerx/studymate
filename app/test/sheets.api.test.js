// Arbeitsblätter über die echte HTTP-Schnittstelle: Hochladen (PDF, DOCX, Handyfoto, Text),
// Grenze 20 MiB, Typ- und Inhaltsprüfung, Namen ohne Pfad, Duplikate, Platz, ein Upload pro
// Person gleichzeitig, abgelehnte grosse Bodies (Antwort kommt an, Verbindung bleibt nutzbar),
// Liste über alle Modulfassungen, Download nur als Anhang mit strengen Headern, abgebrochene
// Downloads, Löschen, getrennte Konten, Gäste, Origin-Schutz, Fehlercodes und kein Dateiinhalt
// (und kein Serverfehler) im Log. Echte Konten über Anmeldelinks; alle Dateien synthetisch.
import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { saveModule } from '../server/modules/store.js';
import { MAX_SHEET_BYTES } from '../shared/sheets.js';
import { MODULE_901 } from './fixtures/module-901.js';
import { authClient, captureConsole } from './helpers/auth-client.js';
import {
  docxBytes, exeBytes, heicBytes, jpegBytes, pdfBytes, plainZipBytes, pngBytes, xlsxLikeBytes,
} from './helpers/sheet-files.js';
import { cookiesFrom, request, startTestServer } from './helpers/test-server.js';

/** @type {Awaited<ReturnType<typeof startTestServer>>} */
let server;
/** @typedef {{ cookie: string, id: string }} Person */
/** @type {Person} */
let owner;
/** @type {Person} */
let other;
/** @type {Person} */
let guest;

const { sameOrigin, requestLink, lastToken, verify } = authClient(() => server);

/** Zeichen aus Codepunkt (Steuerzeichen stehen so nie roh im Quelltext) */
const ch = (/** @type {number} */ code) => String.fromCodePoint(code);

/** @param {string} cookie */
function userIdOf(cookie) {
  const pair = cookie.split('; ').find((part) => part.startsWith('better-auth.session_token='));
  const token = decodeURIComponent(pair?.split('=')[1] ?? '').split('.')[0];
  const row = server.app.db.prepare('SELECT "userId" FROM session WHERE token = ?').get(token);
  assert.ok(row, 'Session in der Datenbank');
  return String(row.userId);
}

/** @param {string} email @returns {Promise<Person>} */
async function newAccount(email) {
  assert.equal((await requestLink(email)).status, 200);
  const cookie = cookiesFrom((await verify(lastToken())).headers);
  return { cookie, id: userIdOf(cookie) };
}

before(async () => {
  server = await startTestServer();
  // 904: zweites vorbereitetes Modul (Duplikate gelten pro Modulfassung)
  saveModule(server.app.db, { ...MODULE_901, number: '904', version: 1, versionLabel: '1.0', title: 'Testmodul Zweitmodul' },
    { sourceFile: 'module-904.js', sourceSha256: 'test' });
  owner = await newAccount('sheets.owner@stu.gbchur.ch');
  other = await newAccount('sheets.other@stu.gbchur.ch');
  const res = await request(server.port, 'POST', '/api/auth/sign-in/anonymous', { headers: sameOrigin(), body: '{}' });
  assert.equal(res.status, 200, res.text);
  const cookie = cookiesFrom(res.headers);
  guest = { cookie, id: userIdOf(cookie) };
});

after(() => server.stop());

const uploadsDir = () => path.join(server.dir, 'uploads');
/** Dateien im Ordner einer Person @param {Person} person */
const filesOf = (person) => {
  const dir = path.join(uploadsDir(), person.id);
  return fs.existsSync(dir) ? fs.readdirSync(dir).sort() : [];
};
/** @param {Person} person */
const rowCount = (person) => Number(server.app.db.prepare('SELECT count(*) AS n FROM sheet WHERE user_id = ?').get(person.id)?.n);

/**
 * Lädt eine Datei hoch wie der Browser (XHR mit rohem Body, Name kodiert im Header).
 * @param {Person | null} person
 * @param {string} name
 * @param {Buffer | string} body
 * @param {{ module?: string, headers?: Record<string, string> }} [options]
 */
function upload(person, name, body, { module = '901', headers = {} } = {}) {
  return request(server.port, 'POST', `/api/sheets?module=${module}`, {
    headers: {
      Origin: server.origin,
      'Content-Type': 'application/octet-stream',
      'X-Sheet-Name': encodeURIComponent(name),
      ...(person ? { Cookie: person.cookie } : {}),
      ...headers,
    },
    body,
  });
}

/** @param {Person | null} person @param {string} [module] */
const list = (person, module = '901') => request(server.port, 'GET', `/api/sheets?module=${module}`, { headers: person ? { Cookie: person.cookie } : {} });

/** @param {Person | null} person @param {string} id @param {Record<string, string>} [headers] */
const remove = (person, id, headers = { Origin: server.origin }) => request(server.port, 'DELETE', `/api/sheets/${id}`, {
  headers: { ...(person ? { Cookie: person.cookie } : {}), ...headers },
});

/**
 * Download als rohe Bytes.
 * @param {Person | null} person
 * @param {string} id
 * @param {'GET' | 'HEAD'} [method]
 * @returns {Promise<{ status: number, headers: http.IncomingHttpHeaders, body: Buffer }>}
 */
function download(person, id, method = 'GET') {
  return new Promise((resolve, reject) => {
    const req = http.request({
      host: '127.0.0.1', port: server.port, method, path: `/api/sheets/${id}/file`, headers: person ? { Cookie: person.cookie } : {},
    }, (res) => {
      /** @type {Buffer[]} */
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks) }));
    });
    req.on('error', reject);
    req.end();
  });
}

/**
 * Schickt nur die Header (mit angekündigter Grösse) und wartet auf die Antwort, ohne ein Byte
 * des Bodys zu senden: So zeigt sich, dass der Server vor dem Lesen entscheidet. Bricht die
 * Verbindung nach der Antwort ab, ist das in Ordnung (der Server schliesst sie).
 * @param {Person} person
 * @param {string} name
 * @param {number} contentLength
 * @returns {Promise<{ status: number, headers: http.IncomingHttpHeaders, json: any }>}
 */
function uploadHeadersOnly(person, name, contentLength) {
  return new Promise((resolve, reject) => {
    const req = http.request({
      host: '127.0.0.1', port: server.port, method: 'POST', path: '/api/sheets?module=901',
      headers: { Origin: server.origin, Cookie: person.cookie, 'X-Sheet-Name': encodeURIComponent(name), 'Content-Length': String(contentLength) },
    });
    let answered = false;
    req.on('response', (res) => {
      answered = true;
      /** @type {Buffer[]} */
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('end', () => {
        req.destroy();
        resolve({ status: res.statusCode ?? 0, headers: res.headers, json: JSON.parse(Buffer.concat(chunks).toString('utf8')) });
      });
    });
    req.on('error', (error) => {
      if (!answered) reject(error);
    });
    req.flushHeaders();
  });
}

/**
 * Rohe HTTP-Anfrage über TCP (für Fälle, die http.request nicht erzeugt, z. B. ganz ohne Content-Length).
 * @param {string} head Anfragezeile und Header ohne abschliessende Leerzeile
 */
function rawRequest(head) {
  return new Promise((resolve, reject) => {
    const socket = net.connect(server.port, '127.0.0.1', () => socket.write(`${head}\r\n\r\n`));
    /** @type {Buffer[]} */
    const chunks = [];
    socket.on('data', (chunk) => chunks.push(chunk));
    socket.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    socket.on('error', reject);
  });
}

/**
 * Wartet, bis die Bedingung gilt (höchstens 3 s).
 * @param {() => boolean} condition
 * @param {string} what
 */
async function waitFor(condition, what) {
  for (let i = 0; i < 300; i++) {
    if (condition()) return;
    await sleep(10);
  }
  assert.fail(`Zeitüberschreitung: ${what}`);
}

/** PDF mit genau dieser Grösse @param {number} size */
function pdfOfSize(size) {
  const content = Buffer.alloc(size, 0x20);
  content.write('%PDF-1.4\n', 0, 'latin1');
  return content;
}

const SHEET_KEYS = ['createdAt', 'error', 'id', 'job', 'kind', 'matchedObjectives', 'name', 'originalDeleted', 'questionCount', 'size', 'status', 'version'];
/** Felder eines Blatts, das noch nicht verarbeitet ist (ohne KI bleibt es so) */
const UNPROCESSED = { error: null, matchedObjectives: null, questionCount: null, originalDeleted: false, job: null };

/**
 * Lädt einen (grossen) Body ganz hoch und wartet, bis die Antwort da ist UND alles gesendet ist.
 * Schliesst der Server die Verbindung, ohne den Body zu lesen, scheitert das Senden (EPIPE,
 * ECONNRESET) und damit der Test. Mit agent lässt sich prüfen, ob die Verbindung weiterlebt.
 * @param {Record<string, string>} headers
 * @param {Buffer} body
 * @param {{ rawPath?: string, agent?: http.Agent }} [options]
 * @returns {Promise<{ status: number, headers: http.IncomingHttpHeaders, json: any }>}
 */
function sendWholeBody(headers, body, { rawPath = '/api/sheets?module=901', agent } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({
      host: '127.0.0.1', port: server.port, method: 'POST', path: rawPath, agent,
      headers: { ...headers, 'Content-Length': String(body.length) },
    });
    /** @type {{ status: number, headers: http.IncomingHttpHeaders, json: any } | null} */
    let response = null;
    let sent = false;
    const done = () => {
      if (response && sent) resolve(response);
    };
    req.on('response', (res) => {
      /** @type {Buffer[]} */
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('end', () => {
        response = { status: res.statusCode ?? 0, headers: res.headers, json: JSON.parse(Buffer.concat(chunks).toString('utf8')) };
        done();
      });
    });
    req.on('finish', () => {
      sent = true;
      done();
    });
    req.on('error', reject);
    req.end(body);
  });
}

/**
 * GET über einen bestimmten Agent; meldet, ob die Verbindung wiederverwendet wurde.
 * @param {http.Agent} agent
 * @param {string} rawPath
 * @returns {Promise<{ status: number, reused: boolean }>}
 */
function getWith(agent, rawPath) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port: server.port, method: 'GET', path: rawPath, agent }, (res) => {
      res.resume();
      res.on('end', () => resolve({ status: res.statusCode ?? 0, reused: req.reusedSocket }));
    });
    req.on('error', reject);
    req.end();
  });
}

/**
 * Startet einen Upload, schickt nur den Anfang und wartet, bis der Server mit dem Empfang
 * begonnen hat. finish() schickt den Rest und liefert die Antwort.
 * @param {Person} person
 * @param {string} name
 * @param {Buffer} content
 */
async function startSlowUpload(person, name, content) {
  const before = filesOf(person).length;
  const req = http.request({
    host: '127.0.0.1', port: server.port, method: 'POST', path: '/api/sheets?module=901',
    headers: { Origin: server.origin, Cookie: person.cookie, 'X-Sheet-Name': encodeURIComponent(name), 'Content-Length': String(content.length) },
  });
  /** @type {Promise<{ status: number, json: any }>} */
  const answer = new Promise((resolve, reject) => {
    req.on('response', (res) => {
      /** @type {Buffer[]} */
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, json: JSON.parse(Buffer.concat(chunks).toString('utf8')) }));
    });
    req.on('error', reject);
  });
  answer.catch(() => {});
  req.write(content.subarray(0, 1000));
  await waitFor(() => filesOf(person).length === before + 1, 'Empfang beginnt');
  return {
    finish: () => {
      req.end(content.subarray(1000));
      return answer;
    },
    abort: () => req.destroy(),
  };
}

test('Ohne Session: 401 für Liste, Upload, Download (GET und HEAD) und Löschen', async () => {
  const id = 'A'.repeat(22);
  for (const res of [
    await list(null),
    await upload(null, 'Blatt.pdf', pdfBytes()),
    await download(null, id).then((r) => ({ status: r.status, json: JSON.parse(r.body.toString('utf8')) })),
    await remove(null, id),
  ]) {
    assert.equal(res.status, 401);
    assert.deepEqual(res.json, { error: 'not_signed_in' });
  }
  assert.equal((await download(null, id, 'HEAD')).status, 401);
  assert.equal(fs.existsSync(uploadsDir()), false, 'nichts angelegt');
});

test('Fertig, wenn: PDF, DOCX, Handyfoto (JPEG) und Text lassen sich hochladen und stehen mit «received» in der Liste', async () => {
  assert.deepEqual((await list(owner)).json, { sheets: [], version: 2, reading: false });
  const files = /** @type {Array<[string, Buffer, string]>} */ ([
    ['Arbeitsblatt 1.pdf', pdfBytes('Aufgabe 1'), 'pdf'],
    ['Übung Netzwerk.docx', docxBytes('Aufgabe 2'), 'docx'],
    ['IMG_2041.jpg', jpegBytes('Handyfoto'), 'image'],
    ['Notizen.txt', Buffer.from('Notizen zur Lektion\nSubnetz: 255.255.255.0\n'), 'text'],
  ]);
  /** @type {string[]} */
  const ids = [];
  for (const [name, content, kind] of files) {
    const res = await upload(owner, name, content);
    assert.equal(res.status, 201, `${name}: ${res.text}`);
    assert.deepEqual(Object.keys(res.json.sheet).sort(), SHEET_KEYS);
    assert.deepEqual({ ...res.json.sheet, id: '', createdAt: '' }, { id: '', name, kind, size: content.length, status: 'received', version: 2, createdAt: '', ...UNPROCESSED });
    assert.match(res.json.sheet.id, /^[A-Za-z0-9_-]{22}$/);
    assert.notEqual(res.headers.connection, 'close', 'nach einem gelungenen Upload bleibt die Verbindung offen');
    assert.equal(res.headers['cache-control'], 'no-store');
    ids.push(res.json.sheet.id);
  }

  const res = await list(owner);
  assert.equal(res.status, 200);
  assert.equal(res.headers['cache-control'], 'no-store');
  assert.deepEqual(Object.keys(res.json).sort(), ['reading', 'sheets', 'version']);
  assert.equal(res.json.reading, false, 'ohne KI liest dieser Server keine Blätter');
  assert.equal(res.json.version, 2, 'aktuelle Fassung von 901 laut Katalog');
  // Neueste zuerst; nur die Felder für die Anzeige (kein Hash, kein Pfad, keine Person)
  assert.deepEqual(res.json.sheets.map((/** @type {any} */ s) => [s.name, s.kind, s.status]),
    files.map(([name, , kind]) => [name, kind, 'received']).reverse());
  assert.deepEqual(res.json.sheets.map((/** @type {any} */ s) => s.id), [...ids].reverse());
  for (const sheet of res.json.sheets) assert.deepEqual(Object.keys(sheet).sort(), SHEET_KEYS);
  assert.doesNotMatch(res.text, /sha256|uploads|user_id|\/tmp|studymate-test-/);

  // Auf der Platte: <uploads>/<Person>/<ID>, Inhalt unverändert, Ordner 0700, Dateien 0600
  const dir = path.join(uploadsDir(), owner.id);
  assert.equal(fs.statSync(dir).mode & 0o777, 0o700);
  assert.equal(fs.statSync(uploadsDir()).mode & 0o077, 0, 'Ablageordner für andere zu');
  files.forEach(([, content], i) => {
    const file = path.join(dir, ids[i]);
    assert.deepEqual(fs.readFileSync(file), content);
    assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  });
  // In der Datenbank mit der Fassung aus dem Katalog (901 → Version 2)
  const row = server.app.db.prepare('SELECT module_number, module_version, status FROM sheet WHERE id = ?').get(ids[0]);
  assert.deepEqual({ ...row }, { module_number: '901', module_version: 2, status: 'received' });
});

test('Grenze: genau 20 MiB geht durch, 20 MiB + 1 Byte → 413 aus dem Header, ohne den Body zu lesen', async () => {
  const exact = pdfOfSize(MAX_SHEET_BYTES);
  const ok = await upload(owner, 'Genau 20 MiB.pdf', exact);
  assert.equal(ok.status, 201, ok.text);
  assert.equal(ok.json.sheet.size, MAX_SHEET_BYTES);
  assert.equal(fs.statSync(path.join(uploadsDir(), owner.id, ok.json.sheet.id)).size, MAX_SHEET_BYTES);

  const filesBefore = filesOf(owner);
  const rowsBefore = rowCount(owner);
  const tooLarge = await uploadHeadersOnly(owner, 'Zu gross.pdf', MAX_SHEET_BYTES + 1);
  assert.equal(tooLarge.status, 413);
  assert.deepEqual(tooLarge.json, { error: 'too_large' });
  assert.equal(tooLarge.headers.connection, 'close');
  assert.deepEqual(filesOf(owner), filesBefore, 'keine Datei angelegt');
  assert.equal(rowCount(owner), rowsBefore);

  // Ebenso weit darüber (der Server liest nie mehr als angekündigt), und auch für Fotos: Die
  // 50 MiB gelten nur im Browser vor dem Verkleinern, der Server nimmt höchstens 20 MiB an
  assert.equal((await uploadHeadersOnly(owner, 'Riesig.pdf', 2 ** 40)).status, 413);
  const photo = await uploadHeadersOnly(owner, 'IMG_0001.jpg', MAX_SHEET_BYTES + 1);
  assert.equal(photo.status, 413);
  assert.equal(photo.headers.connection, 'close');
  assert.deepEqual(filesOf(owner), filesBefore);

  assert.equal((await remove(owner, ok.json.sheet.id)).status, 200);
});

test('Typ: .exe, .zip und Namen ohne Endung → 415 unsupported_type, nichts gespeichert', async () => {
  const filesBefore = filesOf(owner);
  for (const [name, content] of /** @type {Array<[string, Buffer]>} */ ([
    ['setup.exe', exeBytes()],
    ['Blatt.pdf.exe', pdfBytes()],
    ['archiv.zip', plainZipBytes()],
    ['tabelle.xlsx', xlsxLikeBytes()],
    ['ohne-endung', pdfBytes()],
    ['.pdf', pdfBytes()],
  ])) {
    const res = await upload(owner, name, content);
    assert.equal(res.status, 415, name);
    assert.deepEqual(res.json, { error: 'unsupported_type' }, name);
  }
  assert.deepEqual(filesOf(owner), filesBefore);
});

test('Inhalt passt nicht zur Endung → 415 content_mismatch; echtes Mini-DOCX wird angenommen', async () => {
  const filesBefore = filesOf(owner);
  const rowsBefore = rowCount(owner);
  for (const [name, content] of /** @type {Array<[string, Buffer]>} */ ([
    ['Rechnung.pdf', exeBytes()],
    ['Archiv.docx', plainZipBytes()],
    ['Tabelle.docx', xlsxLikeBytes()],
    ['Daten.txt', Buffer.from([0x48, 0x61, 0x6c, 0x00, 0x6c, 0x6f, 0x01, 0x02])],
    ['Bild.jpg', pngBytes()],
    ['Bild.png', pngBytes()],
    ['iPhone.heic', heicBytes()],
    ['Getarnt.txt', pdfBytes()],
    ['Foto.jpg', pdfBytes()],
    ['Text.pdf', Buffer.from('Nur Text, kein PDF')],
  ])) {
    const res = await upload(owner, name, content);
    assert.equal(res.status, 415, `${name}: ${res.text}`);
    assert.deepEqual(res.json, { error: 'content_mismatch' }, name);
  }
  assert.deepEqual(filesOf(owner), filesBefore, 'abgelehnte Dateien fallen weg');
  assert.equal(rowCount(owner), rowsBefore);

  const docx = await upload(owner, 'Mini.docx', docxBytes('Kleinstes DOCX'));
  assert.equal(docx.status, 201, docx.text);
  assert.equal(docx.json.sheet.kind, 'docx');
});

test('Namen: Pfadteile, «..» und Steuerzeichen fallen weg; die Datei heisst auf der Platte nur nach ihrer ID', async () => {
  const cases = /** @type {Array<[string, string, Buffer]>} */ ([
    ['../../etc/passwd.txt', 'passwd.txt', Buffer.from('kein Passwort')],
    ['..\\..\\Windows\\System32\\Blatt.pdf', 'Blatt.pdf', pdfBytes('Pfad')],
    ['/var/folders/Foto.jpg', 'Foto.jpg', jpegBytes('Pfad')],
    [`Bl${ch(0)}att${ch(0x1b)}[31m${ch(0x202e)} 2.txt`, 'Blatt[31m 2.txt', Buffer.from('Steuerzeichen')],
  ]);
  for (const [raw, expected, content] of cases) {
    const res = await upload(owner, raw, content);
    assert.equal(res.status, 201, `${raw}: ${res.text}`);
    assert.equal(res.json.sheet.name, expected);
    assert.doesNotMatch(res.json.sheet.name, /[\\/]/);
    assert.ok(fs.existsSync(path.join(uploadsDir(), owner.id, res.json.sheet.id)));
  }
  // Nichts ausserhalb des eigenen Ordners
  assert.deepEqual(fs.readdirSync(server.dir).filter((name) => !name.startsWith('test.db')).sort(), ['uploads']);
  assert.deepEqual(fs.readdirSync(uploadsDir()).sort(), [owner.id].sort());
  const stored = server.app.db.prepare('SELECT file_name FROM sheet').all().map((row) => String(row.file_name));
  for (const name of stored) assert.doesNotMatch(name, /[\\/]|\.\./, name);
});

test('Ungültige Namen → 400 invalid_name (fehlend, kaputt kodiert, nur «..», nur Steuerzeichen)', async () => {
  /** @param {Record<string, string>} headers */
  const send = (headers) => request(server.port, 'POST', '/api/sheets?module=901', {
    headers: { Origin: server.origin, Cookie: owner.cookie, ...headers }, body: pdfBytes(),
  });
  for (const headers of /** @type {Array<Record<string, string>>} */ ([{}, { 'X-Sheet-Name': '' }, { 'X-Sheet-Name': '%E0%A4%A' }, { 'X-Sheet-Name': '%' },
    { 'X-Sheet-Name': '..' }, { 'X-Sheet-Name': '..%2F..%2F' }, { 'X-Sheet-Name': '%00%1F%7F' }, { 'X-Sheet-Name': '%20%20' }])) {
    const res = await send(headers);
    assert.equal(res.status, 400, JSON.stringify(headers));
    assert.deepEqual(res.json, { error: 'invalid_name' });
  }
});

test('Länge: chunked oder ohne Content-Length → 411, leer → 400 empty', async () => {
  const chunked = await upload(owner, 'Blatt.pdf', pdfBytes(), { headers: { 'Transfer-Encoding': 'chunked' } });
  assert.equal(chunked.status, 411);
  assert.deepEqual(chunked.json, { error: 'length_required' });

  const raw = await rawRequest([
    'POST /api/sheets?module=901 HTTP/1.1',
    `Host: 127.0.0.1:${server.port}`,
    `Origin: ${server.origin}`,
    `Cookie: ${owner.cookie}`,
    'X-Sheet-Name: Blatt.pdf',
  ].join('\r\n'));
  assert.match(String(raw), /^HTTP\/1\.1 411 /);
  assert.match(String(raw), /\{"error":"length_required"\}/);

  const empty = await upload(owner, 'Leer.pdf', Buffer.alloc(0));
  assert.equal(empty.status, 400);
  assert.deepEqual(empty.json, { error: 'empty' });
});

test('Modul: ungültige Nummer → 400; unbekannt, nicht im Pilot oder nicht vorbereitet → 404', async () => {
  for (const module of ['', 'abc', '099', '1000', '90']) {
    assert.deepEqual((await list(owner, module)).json, { error: 'invalid_module' }, module);
    assert.equal((await upload(owner, 'Blatt.pdf', pdfBytes(), { module })).status, 400, module);
  }
  const filesBefore = filesOf(owner);
  for (const module of ['902', '903', '999']) {
    const listed = await list(owner, module);
    assert.equal(listed.status, 404, module);
    assert.deepEqual(listed.json, { error: 'module_not_ready' });
    const res = await upload(owner, 'Blatt.pdf', pdfBytes(`Modul ${module}`), { module });
    assert.equal(res.status, 404, module);
    assert.deepEqual(res.json, { error: 'module_not_ready' });
  }
  assert.deepEqual(filesOf(owner), filesBefore);
});

test('Duplikat: derselbe Inhalt im selben Modul → 409 mit dem früheren Namen; in einem anderen Modul erlaubt', async () => {
  const content = pdfBytes(`Duplikat ${randomUUID()}`);
  const first = await upload(owner, 'Zuerst.pdf', content);
  assert.equal(first.status, 201);
  const filesBefore = filesOf(owner);
  const again = await upload(owner, 'Nochmal.pdf', content);
  assert.equal(again.status, 409);
  assert.deepEqual(again.json, { error: 'duplicate', name: 'Zuerst.pdf' });
  assert.deepEqual(filesOf(owner), filesBefore, 'die zweite Datei fällt weg');

  const elsewhere = await upload(owner, 'Nochmal.pdf', content, { module: '904' });
  assert.equal(elsewhere.status, 201, elsewhere.text);
  assert.deepEqual((await list(owner, '904')).json.sheets.map((/** @type {any} */ s) => s.name), ['Nochmal.pdf']);
  // Eine andere Person darf denselben Inhalt haben
  assert.equal((await upload(other, 'Zuerst.pdf', content)).status, 201);
});

test('Platz: ein fast volles Konto bekommt 409 storage_full; genau bis zur Grenze geht es', async () => {
  const used = Number(server.app.db.prepare('SELECT coalesce(sum(size), 0) AS n FROM sheet WHERE user_id = ?').get(owner.id)?.n);
  const free = 300 * 1024 * 1024 - used;
  const insert = server.app.db.prepare(`INSERT INTO sheet (id, user_id, module_number, module_version, file_name, kind, size, sha256, status, created_at)
    VALUES (?, ?, '903', 1, 'Füller.pdf', 'pdf', ?, ?, 'received', ?)`);
  /** @type {string[]} */
  const fillers = [];
  for (let rest = free - 100; rest > 0; rest -= MAX_SHEET_BYTES) {
    const id = randomBytes(16).toString('base64url');
    insert.run(id, owner.id, Math.min(rest, MAX_SHEET_BYTES), randomBytes(32).toString('hex'), new Date().toISOString());
    fillers.push(id);
  }
  try {
    const filesBefore = filesOf(owner);
    const full = await upload(owner, 'Zu viel.pdf', pdfOfSize(101));
    assert.equal(full.status, 409);
    assert.deepEqual(full.json, { error: 'storage_full' });
    assert.deepEqual(filesOf(owner), filesBefore);
    const fits = await upload(owner, 'Passt genau.pdf', pdfOfSize(100));
    assert.equal(fits.status, 201, fits.text);
    assert.equal((await remove(owner, fits.json.sheet.id)).status, 200);
    // Andere Konten sind davon nicht betroffen
    assert.equal((await upload(other, 'Anderes Konto.pdf', pdfOfSize(101))).status, 201);
  } finally {
    for (const id of fillers) server.app.db.prepare('DELETE FROM sheet WHERE id = ?').run(id);
  }
});

test('Download: nur als Anhang (RFC 6266, Umlaute und Anführungszeichen), passender Typ, nosniff, eigene CSP; HEAD ohne Body', async () => {
  const name = 'Prüfung "Netz" – Übersicht (1) 100%.txt';
  const content = Buffer.from('Inhalt mit Umlauten: äöü\n<script>alert(1)</script>\n');
  const res = await upload(owner, name, content);
  assert.equal(res.status, 201, res.text);
  const { id } = res.json.sheet;

  const got = await download(owner, id);
  assert.equal(got.status, 200);
  assert.deepEqual(got.body, content);
  assert.equal(got.headers['content-type'], 'text/plain; charset=utf-8');
  assert.equal(got.headers['content-length'], String(content.length));
  assert.equal(got.headers['content-disposition'],
    'attachment; filename="Pr_fung _Netz_ _ _bersicht (1) 100_.txt"; '
    + "filename*=UTF-8''Pr%C3%BCfung%20%22Netz%22%20%E2%80%93%20%C3%9Cbersicht%20%281%29%20100%25.txt");
  const encoded = /filename\*=UTF-8''([^;]+)$/.exec(String(got.headers['content-disposition']))?.[1] ?? '';
  assert.equal(decodeURIComponent(encoded), name);
  assert.equal(got.headers['x-content-type-options'], 'nosniff');
  assert.equal(got.headers['content-security-policy'], "default-src 'none'; sandbox");
  assert.equal(got.headers['cache-control'], 'no-store');

  const head = await download(owner, id, 'HEAD');
  assert.equal(head.status, 200);
  assert.equal(head.body.length, 0);
  for (const header of ['content-type', 'content-length', 'content-disposition', 'content-security-policy', 'x-content-type-options']) {
    assert.equal(head.headers[header], got.headers[header], header);
  }

  // Apostroph und Klammern sind im kodierten Namen escapt (sonst endete filename* zu früh)
  const apostrophe = await upload(owner, "Lena's Blatt (final).pdf", pdfBytes('Apostroph'));
  const disposition = String((await download(owner, apostrophe.json.sheet.id, 'HEAD')).headers['content-disposition']);
  assert.equal(disposition, `attachment; filename="Lena's Blatt (final).pdf"; filename*=UTF-8''Lena%27s%20Blatt%20%28final%29.pdf`);
});

test('Download: Typ je nach Art (PDF, DOCX, JPEG, Text), Inhalt unverändert', async () => {
  const expected = /** @type {Array<[string, Buffer, string]>} */ ([
    ['Typ.pdf', pdfBytes('Typ'), 'application/pdf'],
    ['Typ.docx', docxBytes('Typ'), 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'],
    ['Typ.JPEG', jpegBytes('Typ'), 'image/jpeg'],
    ['Typ.txt', Buffer.from('Typ'), 'text/plain; charset=utf-8'],
  ]);
  for (const [name, content, type] of expected) {
    const res = await upload(owner, name, content);
    assert.equal(res.status, 201, `${name}: ${res.text}`);
    const got = await download(owner, res.json.sheet.id);
    assert.equal(got.status, 200);
    assert.equal(got.headers['content-type'], type, name);
    assert.match(String(got.headers['content-disposition']), /^attachment; /);
    assert.deepEqual(got.body, content, name);
  }
});

test('Getrennte Konten: fremde IDs → 404 für Download und Löschen (wie unbekannte), die Liste bleibt leer', async () => {
  const mine = await upload(owner, 'Privat.pdf', pdfBytes(`Privat ${randomUUID()}`));
  assert.equal(mine.status, 201);
  const { id } = mine.json.sheet;
  const unknown = await download(other, 'B'.repeat(22));
  for (const res of [await download(other, id), await download(other, id, 'HEAD')]) {
    assert.equal(res.status, 404);
  }
  const foreign = await download(other, id);
  assert.deepEqual(foreign.body, unknown.body, 'fremd und unbekannt sind nicht zu unterscheiden');
  assert.deepEqual(JSON.parse(foreign.body.toString('utf8')), { error: 'sheet_not_found' });

  const deleted = await remove(other, id);
  assert.equal(deleted.status, 404);
  assert.deepEqual(deleted.json, { error: 'sheet_not_found' });
  assert.ok(fs.existsSync(path.join(uploadsDir(), owner.id, id)), 'Datei bleibt');
  assert.equal((await download(owner, id)).status, 200, 'für die Besitzerin weiter da');

  // Die andere Person sieht nur ihre eigenen Blätter (aus den Tests oben), keins der Besitzerin
  const otherList = (await list(other)).json.sheets.map((/** @type {any} */ s) => s.id);
  const ownerIds = new Set((await list(owner)).json.sheets.map((/** @type {any} */ s) => s.id));
  assert.equal(otherList.filter((/** @type {string} */ sheetId) => ownerIds.has(sheetId)).length, 0);
  assert.ok(!otherList.includes(id));
  // Ein ganz neues Konto sieht nichts
  const third = await newAccount('sheets.third@stu.gbchur.ch');
  assert.deepEqual((await list(third)).json, { sheets: [], version: 2, reading: false });
});

test('Gäste: Liste und Upload → 403 account_required, Download und Löschen fremder IDs → 404', async () => {
  const listed = await list(guest);
  assert.equal(listed.status, 403);
  assert.deepEqual(listed.json, { error: 'account_required' });
  const uploaded = await upload(guest, 'Gast.pdf', pdfBytes('Gast'));
  assert.equal(uploaded.status, 403);
  assert.deepEqual(uploaded.json, { error: 'account_required' });
  assert.equal(fs.existsSync(path.join(uploadsDir(), guest.id)), false);
  assert.equal(rowCount(guest), 0);

  const [sheet] = (await list(owner)).json.sheets;
  assert.equal((await download(guest, sheet.id)).status, 404);
  assert.equal((await download(guest, sheet.id, 'HEAD')).status, 404);
  assert.equal((await remove(guest, sheet.id)).status, 404);
  assert.ok(fs.existsSync(path.join(uploadsDir(), owner.id, sheet.id)));
});

test('Origin-Schutz: Upload und Löschen von fremder oder ohne Origin → 403, nichts passiert', async () => {
  const filesBefore = filesOf(owner);
  for (const origin of ['http://evil.example', 'null', `http://localhost:${server.port}`, `${server.origin}.evil.example`]) {
    const res = await upload(owner, 'Fremd.pdf', pdfBytes(origin), { headers: { Origin: origin } });
    assert.equal(res.status, 403, origin);
    assert.deepEqual(res.json, { error: 'forbidden_origin' });
  }
  const withoutOrigin = await request(server.port, 'POST', '/api/sheets?module=901', {
    headers: { Cookie: owner.cookie, 'X-Sheet-Name': 'Ohne.pdf' }, body: pdfBytes('ohne Origin'),
  });
  assert.equal(withoutOrigin.status, 403);
  assert.deepEqual(filesOf(owner), filesBefore);

  const [sheet] = (await list(owner)).json.sheets;
  for (const headers of /** @type {Array<Record<string, string>>} */ ([{ Origin: 'http://evil.example' }, {}])) {
    const res = await remove(owner, sheet.id, headers);
    assert.equal(res.status, 403, JSON.stringify(headers));
    assert.deepEqual(res.json, { error: 'forbidden_origin' });
  }
  assert.ok(fs.existsSync(path.join(uploadsDir(), owner.id, sheet.id)), 'nicht gelöscht');
});

test('Methoden: falsche Methode → 405 mit Allow', async () => {
  const headers = { Origin: server.origin, Cookie: owner.cookie };
  const id = 'C'.repeat(22);
  for (const [method, url, allow] of [
    ['PUT', '/api/sheets?module=901', 'GET, HEAD, POST'],
    ['DELETE', '/api/sheets?module=901', 'GET, HEAD, POST'],
    ['GET', `/api/sheets/${id}`, 'DELETE'],
    ['POST', `/api/sheets/${id}`, 'DELETE'],
    ['PATCH', `/api/sheets/${id}`, 'DELETE'],
    ['POST', `/api/sheets/${id}/file`, 'GET, HEAD'],
    ['DELETE', `/api/sheets/${id}/file`, 'GET, HEAD'],
  ]) {
    const res = await request(server.port, method, url, { headers });
    assert.equal(res.status, 405, `${method} ${url}`);
    assert.equal(res.headers.allow, allow, `${method} ${url}`);
  }
});

test('Löschen: Eintrag und Datei sind weg, der Ordner bleibt privat; zweimal löschen → 404', async () => {
  const res = await upload(owner, 'Weg damit.pdf', pdfBytes(`Löschen ${randomUUID()}`));
  assert.equal(res.status, 201);
  const { id } = res.json.sheet;
  const file = path.join(uploadsDir(), owner.id, id);
  assert.ok(fs.existsSync(file));

  const deleted = await remove(owner, id);
  assert.equal(deleted.status, 200);
  assert.deepEqual(deleted.json, { ok: true });
  assert.equal(fs.existsSync(file), false, 'Datei gelöscht');
  assert.equal(server.app.db.prepare('SELECT 1 FROM sheet WHERE id = ?').get(id), undefined, 'Eintrag gelöscht');
  assert.ok(!(await list(owner)).json.sheets.some((/** @type {any} */ s) => s.id === id));
  assert.equal((await download(owner, id)).status, 404);
  assert.equal((await remove(owner, id)).status, 404);
  assert.equal(fs.statSync(path.join(uploadsDir(), owner.id)).mode & 0o777, 0o700);
  for (const name of filesOf(owner)) assert.equal(fs.statSync(path.join(uploadsDir(), owner.id, name)).mode & 0o777, 0o600, name);

  // Fehlt die Datei auf der Platte, gibt es 404 statt eines kaputten Downloads
  const lost = await upload(owner, 'Verloren.txt', Buffer.from(`verloren ${randomUUID()}`));
  fs.rmSync(path.join(uploadsDir(), owner.id, lost.json.sheet.id));
  assert.equal((await download(owner, lost.json.sheet.id)).status, 404);
  assert.equal((await remove(owner, lost.json.sheet.id)).status, 200);
});

test('Abgebrochener Upload: die halbe Datei verschwindet, es entsteht kein Eintrag', async () => {
  const filesBefore = filesOf(owner);
  const rowsBefore = rowCount(owner);
  const req = http.request({
    host: '127.0.0.1', port: server.port, method: 'POST', path: '/api/sheets?module=901',
    headers: { Origin: server.origin, Cookie: owner.cookie, 'X-Sheet-Name': 'Halb.pdf', 'Content-Length': '100000' },
  });
  req.on('error', () => {});
  const lines = await captureConsole(async () => {
    req.write(pdfOfSize(1000));
    await waitFor(() => filesOf(owner).length === filesBefore.length + 1, 'Empfang beginnt');
    req.destroy();
    await waitFor(() => filesOf(owner).length === filesBefore.length, 'halbe Datei entfernt');
    await sleep(50);
  });
  assert.deepEqual(filesOf(owner), filesBefore);
  assert.equal(rowCount(owner), rowsBefore);
  // «Cancel upload» ist kein Serverfehler: nichts im Log (früher «Fehler bei POST /api/sheets»)
  assert.deepEqual(lines, []);
  // Und die Person darf gleich wieder hochladen (kein hängender «Upload läuft»)
  const next = await upload(owner, 'Nach dem Abbruch.pdf', pdfBytes(`nach Abbruch ${randomUUID()}`));
  assert.equal(next.status, 201, next.text);
});

test('Kein Dateiinhalt im Log: weder bei gelungenen noch bei abgelehnten oder abgebrochenen Uploads', async () => {
  const secret = `GEHEIMER-BLATTINHALT-${randomUUID()}`;
  const forms = [secret, Buffer.from(secret).toString('hex'), Buffer.from(secret).toString('base64'), secret.slice(0, 24)];
  const lines = await captureConsole(async () => {
    const text = await upload(owner, 'Log.txt', Buffer.from(`${secret}\n`));
    assert.equal(text.status, 201);
    assert.equal((await upload(owner, 'Log.pdf', pdfBytes(secret))).status, 201);
    assert.equal((await upload(owner, 'Log.docx', docxBytes(secret))).status, 201);
    assert.equal((await upload(owner, 'Log Kopie.txt', Buffer.from(`${secret}\n`))).status, 409);
    assert.equal((await upload(owner, 'Falsch.pdf', Buffer.from(secret))).status, 415);
    assert.equal((await upload(owner, 'Binär.txt', Buffer.from(`${secret}\0`))).status, 415);
    assert.equal((await upload(owner, 'Falsch.jpg', Buffer.from(secret))).status, 415);
    assert.equal((await upload(owner, 'Programm.exe', Buffer.from(secret))).status, 415);
    assert.equal((await upload(guest, 'Gast.txt', Buffer.from(secret))).status, 403);
    assert.equal((await download(owner, text.json.sheet.id)).body.toString('utf8'), `${secret}\n`);

    // Abbruch mitten im Body
    const before = filesOf(owner).length;
    const req = http.request({
      host: '127.0.0.1', port: server.port, method: 'POST', path: '/api/sheets?module=901',
      headers: { Origin: server.origin, Cookie: owner.cookie, 'X-Sheet-Name': 'Abbruch.txt', 'Content-Length': '100000' },
    });
    req.on('error', () => {});
    req.write(`${secret}\n`.repeat(20));
    await waitFor(() => filesOf(owner).length === before + 1, 'Empfang beginnt');
    req.destroy();
    await waitFor(() => filesOf(owner).length === before, 'halbe Datei entfernt');
    await sleep(50);
  });
  for (const form of forms) {
    assert.ok(lines.every((line) => !line.includes(form)), `Inhalt im Log: ${lines.join('\n')}`);
  }
  assert.ok(lines.every((line) => !/Fehler bei/.test(line)), `Serverfehler im Log: ${lines.join('\n')}`);
});

test('Text, der mit «PKI» oder «MZ» beginnt, und ein ZIP64-DOCX werden angenommen', async () => {
  for (const [name, content, kind] of /** @type {Array<[string, Buffer, string]>} */ ([
    ['PKI.txt', Buffer.from('PKI und Zertifikate\nAufgabe 1: Erkläre die Zertifikatskette.\n'), 'text'],
    ['MZ-Ablauf.txt', Buffer.from('MZ-Ablauf: Mehrzweckhalle reservieren\n'), 'text'],
    ['Word ZIP64.docx', docxBytes(`ZIP64 ${randomUUID()}`, { zip64: true }), 'docx'],
  ])) {
    const res = await upload(owner, name, content);
    assert.equal(res.status, 201, `${name}: ${res.text}`);
    assert.equal(res.json.sheet.kind, kind);
  }
});

test('Abgelehnte Uploads mit grossem Body (5 MiB): Die JSON-Antwort kommt an, die Verbindung bleibt nutzbar', async () => {
  const big = pdfOfSize(5 * 1024 * 1024);
  big.write(randomUUID(), 20, 'latin1');
  const own = { Origin: server.origin, Cookie: owner.cookie, 'X-Sheet-Name': 'Gross.pdf' };
  const filesBefore = filesOf(owner);
  const binary = Buffer.alloc(5 * 1024 * 1024, 0x00);
  /** @type {Array<[string, Record<string, string>, Buffer, string, number, Record<string, unknown>]>} */
  const cases = [
    ['ohne Session', { Origin: server.origin, 'X-Sheet-Name': 'Gross.pdf' }, big, '/api/sheets?module=901', 401, { error: 'not_signed_in' }],
    ['Gast', { ...own, Cookie: guest.cookie }, big, '/api/sheets?module=901', 403, { error: 'account_required' }],
    ['fremde Origin', { ...own, Origin: 'http://evil.example' }, big, '/api/sheets?module=901', 403, { error: 'forbidden_origin' }],
    ['ungültiges Modul', own, big, '/api/sheets?module=abc', 400, { error: 'invalid_module' }],
    ['Modul nicht bereit', own, big, '/api/sheets?module=902', 404, { error: 'module_not_ready' }],
    ['ungültiger Name', { ...own, 'X-Sheet-Name': '..' }, big, '/api/sheets?module=901', 400, { error: 'invalid_name' }],
    ['.exe', { ...own, 'X-Sheet-Name': 'setup.exe' }, big, '/api/sheets?module=901', 415, { error: 'unsupported_type' }],
    ['Inhalt passt nicht', { ...own, 'X-Sheet-Name': 'Daten.txt' }, binary, '/api/sheets?module=901', 415, { error: 'content_mismatch' }],
  ];
  for (const [what, headers, body, rawPath, status, json] of cases) {
    const agent = new http.Agent({ keepAlive: true, maxSockets: 1 });
    try {
      const res = await sendWholeBody(headers, body, { rawPath, agent });
      assert.equal(res.status, status, what);
      assert.deepEqual(res.json, json, what);
      assert.notEqual(res.headers.connection, 'close', what);
      // Dieselbe Verbindung trägt die nächste Anfrage: Der Rest des Bodys wurde sauber verworfen
      const next = await getWith(agent, '/api/session');
      assert.deepEqual(next, { status: 200, reused: true }, what);
    } finally {
      agent.destroy();
    }
  }
  assert.deepEqual(filesOf(owner), filesBefore, 'nichts gespeichert');

  // Duplikat und voller Platz: ebenso
  const first = await sendWholeBody(own, big);
  assert.equal(first.status, 201);
  const duplicate = await sendWholeBody({ ...own, 'X-Sheet-Name': 'Gross Kopie.pdf' }, big);
  assert.equal(duplicate.status, 409);
  assert.deepEqual(duplicate.json, { error: 'duplicate', name: 'Gross.pdf' });
  assert.equal((await remove(owner, first.json.sheet.id)).status, 200);

  const used = Number(server.app.db.prepare('SELECT coalesce(sum(size), 0) AS n FROM sheet WHERE user_id = ?').get(owner.id)?.n);
  const insert = server.app.db.prepare(`INSERT INTO sheet (id, user_id, module_number, module_version, file_name, kind, size, sha256, status, created_at)
    VALUES (?, ?, '903', 1, 'Füller.pdf', 'pdf', ?, ?, 'received', ?)`);
  /** @type {string[]} */
  const fillers = [];
  for (let rest = 300 * 1024 * 1024 - used - 1024 * 1024; rest > 0; rest -= MAX_SHEET_BYTES) {
    const id = randomBytes(16).toString('base64url');
    insert.run(id, owner.id, Math.min(rest, MAX_SHEET_BYTES), randomBytes(32).toString('hex'), new Date().toISOString());
    fillers.push(id);
  }
  try {
    const agent = new http.Agent({ keepAlive: true, maxSockets: 1 });
    try {
      const full = await sendWholeBody(own, big, { agent });
      assert.equal(full.status, 409);
      assert.deepEqual(full.json, { error: 'storage_full' });
      assert.deepEqual(await getWith(agent, '/api/session'), { status: 200, reused: true });
    } finally {
      agent.destroy();
    }
  } finally {
    for (const id of fillers) server.app.db.prepare('DELETE FROM sheet WHERE id = ?').run(id);
  }
  assert.deepEqual(filesOf(owner), filesBefore);
});

test('Ein Upload pro Person: ein zweiter gleichzeitig → 409 upload_in_progress; andere Personen nicht betroffen', async () => {
  const content = pdfOfSize(300_000);
  content.write(randomUUID(), 20, 'latin1');
  const slow = await startSlowUpload(owner, 'Langsam.pdf', content);

  const second = await upload(owner, 'Zweiter.pdf', pdfBytes(`zweiter ${randomUUID()}`));
  assert.equal(second.status, 409);
  assert.deepEqual(second.json, { error: 'upload_in_progress' });
  // Auch mit grossem Body kommt die Antwort an
  const big = pdfOfSize(3 * 1024 * 1024);
  big.write(randomUUID(), 20, 'latin1');
  const bigSecond = await sendWholeBody({ Origin: server.origin, Cookie: owner.cookie, 'X-Sheet-Name': 'Gross zweiter.pdf' }, big);
  assert.equal(bigSecond.status, 409);
  assert.deepEqual(bigSecond.json, { error: 'upload_in_progress' });

  const parallel = await upload(other, 'Parallel.pdf', pdfBytes(`parallel ${randomUUID()}`));
  assert.equal(parallel.status, 201, 'eine andere Person lädt gleichzeitig hoch');

  const done = await slow.finish();
  assert.equal(done.status, 201);
  assert.equal(done.json.sheet.size, content.length);
  const after = await upload(owner, 'Danach.pdf', pdfBytes(`danach ${randomUUID()}`));
  assert.equal(after.status, 201, 'nach dem ersten Upload geht es wieder');

  // Auch ein abgebrochener erster Upload gibt den Platz frei
  const aborted = await startSlowUpload(owner, 'Abbruch.pdf', pdfOfSize(300_000));
  aborted.abort();
  await waitFor(() => !filesOf(owner).some((name) => !server.app.db.prepare('SELECT 1 FROM sheet WHERE id = ?').get(name)), 'Teildatei entfernt');
  const again = await upload(owner, 'Wieder.pdf', pdfBytes(`wieder ${randomUUID()}`));
  assert.equal(again.status, 201, again.text);
});

test('Liste: Blätter älterer Modulfassungen stehen mit ihrer version drin, lassen sich laden und löschen', async () => {
  // Wie nach einem Katalog-Update: ein Blatt zur Fassung 1 von Modul 901 (aktuell 2)
  const id = randomBytes(16).toString('base64url');
  const content = pdfBytes(`Fassung 1 ${randomUUID()}`);
  const file = path.join(uploadsDir(), owner.id, id);
  fs.writeFileSync(file, content, { mode: 0o600 });
  server.app.db.prepare(`INSERT INTO sheet (id, user_id, module_number, module_version, file_name, kind, size, sha256, status, created_at)
    VALUES (?, ?, '901', 1, 'Alte Fassung.pdf', 'pdf', ?, ?, 'received', '2000-01-01T00:00:00.000Z')`)
    .run(id, owner.id, content.length, createHash('sha256').update(content).digest('hex'));

  const res = await list(owner);
  assert.equal(res.json.version, 2);
  assert.deepEqual(res.json.sheets.at(-1), {
    id, name: 'Alte Fassung.pdf', kind: 'pdf', size: content.length, status: 'received', version: 1, createdAt: '2000-01-01T00:00:00.000Z',
    ...UNPROCESSED,
  });
  assert.ok(res.json.sheets.some((/** @type {any} */ s) => s.version === 2));
  assert.equal((await list(owner, '904')).json.version, 1);

  // Derselbe Inhalt in der aktuellen Fassung ist kein Duplikat
  const current = await upload(owner, 'Neue Fassung.pdf', content);
  assert.equal(current.status, 201, current.text);
  assert.equal(current.json.sheet.version, 2);

  assert.deepEqual((await download(owner, id)).body, content);
  assert.equal((await remove(owner, id)).status, 200);
  assert.equal(fs.existsSync(file), false);
  assert.ok(!(await list(owner)).json.sheets.some((/** @type {any} */ s) => s.id === id));
});

test('Abgebrochene Downloads schliessen die Datei wieder; danach ist das Blatt samt Datei löschbar', async () => {
  const big = pdfOfSize(8 * 1024 * 1024);
  big.write(randomUUID(), 20, 'latin1');
  const res = await upload(owner, 'Zum Abbrechen.pdf', big);
  assert.equal(res.status, 201, res.text);
  const { id } = res.json.sheet;
  const file = path.join(uploadsDir(), owner.id, id);
  // Offene Dateideskriptoren dieses Prozesses (Server und Client laufen hier zusammen)
  const canCount = fs.existsSync('/dev/fd');
  const openFds = () => (canCount ? fs.readdirSync('/dev/fd').length : 0);
  const baseline = openFds();

  for (let i = 0; i < 5; i++) {
    await new Promise((resolve) => {
      const req = http.request({
        host: '127.0.0.1', port: server.port, method: 'GET', path: `/api/sheets/${id}/file`, headers: { Cookie: owner.cookie }, agent: false,
      }, (response) => {
        assert.equal(response.statusCode, 200);
        response.once('data', () => req.destroy());
      });
      req.on('error', () => {});
      req.on('close', () => resolve(undefined));
      req.end();
    });
  }
  await waitFor(() => openFds() <= baseline, `Dateien abgebrochener Downloads geschlossen (vorher ${baseline}, jetzt ${openFds()})`);

  const full = await download(owner, id);
  assert.deepEqual(full.body, big, 'ein vollständiger Download geht weiter');
  assert.equal((await remove(owner, id)).status, 200);
  assert.equal(fs.existsSync(file), false);
});

test('Aufgeräumt: Jede Datei in der Ablage gehört zu einem Eintrag und umgekehrt', () => {
  const ids = new Set(server.app.db.prepare('SELECT id, user_id FROM sheet').all().map((row) => `${row.user_id}/${row.id}`));
  const onDisk = new Set();
  for (const userId of fs.readdirSync(uploadsDir())) {
    assert.equal(fs.statSync(path.join(uploadsDir(), userId)).mode & 0o777, 0o700, userId);
    for (const id of fs.readdirSync(path.join(uploadsDir(), userId))) onDisk.add(`${userId}/${id}`);
  }
  assert.deepEqual([...onDisk].sort(), [...ids].sort());
});
