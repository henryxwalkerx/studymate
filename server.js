#!/usr/bin/env node
'use strict';

/*
 * Lernfluss – kleiner lokaler Server ohne Abhängigkeiten.
 * Liefert die Website aus public/ aus und speichert alle Lernsets in data/sets.json.
 */

const http = require('http');
const net = require('net');
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');

const BASE_PORT = Number(process.env.PORT) || 3000;
const PORT_TRIES = 10;
const PUBLIC_DIR = path.join(__dirname, 'public');
// LERNFLUSS_DATA erlaubt eine andere Datendatei (z. B. für Tests).
const DATA_FILE = process.env.LERNFLUSS_DATA
  ? path.resolve(process.env.LERNFLUSS_DATA)
  : path.join(__dirname, 'data', 'sets.json');
const DATA_DIR = path.dirname(DATA_FILE);
// Solange ein Server läuft, stehen hier seine PID und sein Port – so schreiben nie zwei Server in dieselbe Datei.
const LOCK_FILE = path.join(DATA_DIR, `.${path.basename(DATA_FILE)}.lock`);
const MAX_BODY = 10 * 1024 * 1024;
const LOCAL_HOST = /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i;
const JSON_TYPE = /^application\/json\s*(;|$)/i;
const OPEN_BROWSER = process.argv.includes('--open');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

// ---------- Datenspeicher ----------

function loadSets() {
  let raw;
  try {
    raw = fs.readFileSync(DATA_FILE, 'utf8');
  } catch (err) {
    if (err.code === 'ENOENT') return [];
    throw err;
  }
  try {
    const data = JSON.parse(raw);
    return Array.isArray(data.sets) ? data.sets : [];
  } catch {
    // Beschädigte Datei niemals überschreiben, sondern sichern.
    const backup = path.join(DATA_DIR, `sets.defekt-${Date.now()}.json`);
    fs.copyFileSync(DATA_FILE, backup);
    console.warn(`⚠️  ${DATA_FILE} war beschädigt – eine Kopie liegt unter ${backup}`);
    return [];
  }
}

let sets = [];
let writeQueue = Promise.resolve();
let pendingWrites = 0;
let fileStamp = null; // Stand der Datei nach dem letzten eigenen Lesen oder Schreiben

function stampOf(file) {
  try {
    const { ino, size, mtimeMs } = fs.statSync(file);
    return `${ino}:${size}:${mtimeMs}`;
  } catch {
    return null;
  }
}

// Wurde die Datei von außen ersetzt (z. B. ein Backup zurückkopiert), gilt ab jetzt ihr Inhalt.
function reloadIfChanged() {
  if (pendingWrites) return;
  const stamp = stampOf(DATA_FILE);
  if (!stamp || stamp === fileStamp) return;
  try {
    const data = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
    if (!Array.isArray(data.sets)) return;
    sets = data.sets;
    fileStamp = stamp;
    console.log('  ↻  Die Datendatei wurde von außen geändert – Lernfluss hat sie neu geladen.');
  } catch {
    // Noch nicht fertig kopiert oder beschädigt: beim nächsten Zugriff erneut versuchen.
  }
}

// Hat seit unserem letzten Lesen/Schreiben jemand anderes gültige Lernsets in die Datei geschrieben?
// Fehlt sie (von außen gelöscht), legt unser Stand sie wie früher neu an. Ist sie kaputt (z. B. von Hand bearbeitet),
// wird sie wie beim Start gesichert und dann überschrieben – außer sie wird vielleicht gerade noch hineinkopiert.
function savedElsewhere() {
  const stamp = stampOf(DATA_FILE);
  if (!stamp || stamp === fileStamp) return false;
  try {
    if (Array.isArray(JSON.parse(fs.readFileSync(DATA_FILE, 'utf8')).sets)) return true;
  } catch {
    const copying = (() => {
      try {
        return Date.now() - fs.statSync(DATA_FILE).mtimeMs < 2000;
      } catch {
        return false; // inzwischen wieder weg
      }
    })();
    if (copying) return true;
  }
  const backup = path.join(DATA_DIR, `sets.defekt-${Date.now()}.json`);
  try {
    fs.copyFileSync(DATA_FILE, backup);
    console.warn(`⚠️  ${DATA_FILE} war beschädigt – eine Kopie liegt unter ${backup}`);
  } catch {
    // inzwischen wieder weg
  }
  return false;
}

function persist() {
  const json = JSON.stringify({ version: 1, sets }, null, 2);
  pendingWrites++;
  const job = writeQueue
    .catch(() => {})
    .then(async () => {
      await fsp.mkdir(DATA_DIR, { recursive: true });
      const tmp = `${DATA_FILE}.${process.pid}.tmp`;
      await fsp.writeFile(tmp, json, 'utf8');
      const written = stampOf(tmp); // Umbenennen lässt ino, Größe und mtime unverändert
      // Erst jetzt, direkt vor dem Ersetzen: Hat inzwischen ein anderer Lernfluss die Datei übernommen
      // (z. B. nach Ctrl + Z und neuem Start), gewinnt dessen Stand – unsere Änderung lädt sich weg.
      try {
        checkLockOwner();
        // Auch wenn er schon wieder beendet ist: Was er gespeichert hat, nicht mit unserem alten Stand überschreiben
        if (savedElsewhere()) {
          throw httpError(409, 'Lernfluss hat inzwischen woanders gespeichert – bitte lade die Seite neu.');
        }
      } catch (err) {
        await fsp.rm(tmp, { force: true });
        fileStamp = null;
        throw err;
      }
      fs.renameSync(tmp, DATA_FILE); // synchron: zwischen Prüfung und Ersetzen bleibt keine Lücke für andere
      // Waren wir genau hier angehalten (Ctrl + Z) und hat inzwischen ein anderer Lernfluss gespeichert, nicht dessen
      // Stand für unseren halten (sonst überschrieben wir ihn beim nächsten Speichern). Gleiche Größe und Zeit: unsere
      // Datei – manche Dateisysteme vergeben beim Umbenennen eine neue ino.
      const now = stampOf(DATA_FILE);
      const rest = (stamp) => stamp?.slice(stamp.indexOf(':'));
      fileStamp = !written || (now && rest(now) === rest(written)) ? now : written;
    })
    .finally(() => {
      pendingWrites--;
    });
  writeQueue = job;
  return job;
}

const newId = () => crypto.randomUUID();
const str = (value, max) => (typeof value === 'string' ? value : '').slice(0, max);
const isPlainObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

function httpError(status, message) {
  return Object.assign(new Error(message), { status, expose: true });
}

function cleanProgress(input) {
  const out = {};
  if (!isPlainObject(input)) return out;
  for (const [key, value] of Object.entries(input)) {
    const stage = Math.floor(Number(value));
    if (stage >= 0 && stage <= 2) out[key.slice(0, 64)] = stage;
  }
  return out;
}

function pickSetFields(body) {
  if (!isPlainObject(body)) throw httpError(400, 'Ungültige Daten');
  const out = {};
  if ('title' in body) out.title = str(body.title, 300).trim() || 'Unbenanntes Lernset';
  if ('description' in body) out.description = str(body.description, 5000);
  if ('cards' in body) {
    if (!Array.isArray(body.cards)) throw httpError(400, 'Karten müssen eine Liste sein');
    const seen = new Set();
    out.cards = body.cards.slice(0, 10000).map((card) => {
      let id = str(card?.id, 64);
      if (!id || seen.has(id)) id = newId();
      seen.add(id);
      return { id, term: str(card?.term, 10000), definition: str(card?.definition, 10000) };
    });
  }
  if ('progress' in body) out.progress = cleanProgress(body.progress);
  if ('settings' in body) out.settings = isPlainObject(body.settings) ? body.settings : {};
  if ('lastStudied' in body) out.lastStudied = Number(body.lastStudied) || null;
  return out;
}

// ---------- HTTP ----------

function send(res, status, data) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(data === undefined ? '' : JSON.stringify(data));
}

function readJson(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    let tooLarge = false;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY) tooLarge = true;
      else chunks.push(chunk);
    });
    req.on('end', () => {
      if (tooLarge) return reject(httpError(413, 'Die Daten sind zu groß'));
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'));
      } catch {
        reject(httpError(400, 'Ungültiges JSON'));
      }
    });
    // Verbindung mitten im Senden abgebrochen (z. B. Tab geschlossen): kein Serverfehler fürs Terminal.
    req.on('error', () => reject(httpError(400, 'Die Anfrage wurde abgebrochen')));
  });
}

// Schutz vor CSRF: Lernsets ändern darf nur Lernfluss selbst, keine andere Website im Browser.
function checkWriteAccess(req) {
  const port = req.socket.localPort;
  const ownOrigins = ['localhost', '127.0.0.1', '[::1]'].map((host) => new URL(`http://${host}:${port}`).origin);
  const { origin } = req.headers;
  if (req.headers['sec-fetch-site'] === 'cross-site' || (origin !== undefined && !ownOrigins.includes(origin))) {
    throw httpError(403, 'Andere Websites dürfen deine Lernsets nicht ändern');
  }
  // Nur JSON: Dafür bräuchte eine fremde Seite eine CORS-Vorabanfrage – und die erlaubt dieser Server nie.
  if (req.method !== 'DELETE' && !JSON_TYPE.test(req.headers['content-type'] || '')) {
    throw httpError(415, 'Die Daten müssen als JSON gesendet werden');
  }
}

async function handleApi(req, res, pathname) {
  // Lebenszeichen für einen zweiten Start (siehe claimDataFile).
  if (pathname === '/api/ping' && req.method === 'GET') return send(res, 200, { app: 'lernfluss', pid: process.pid });
  const parts = pathname.split('/').filter(Boolean); // ['api', 'sets', id?]
  if (parts[1] !== 'sets' || parts.length > 3) throw httpError(404, 'Nicht gefunden');
  if (req.method === 'POST' || req.method === 'PUT' || req.method === 'DELETE') checkWriteAccess(req);
  reloadIfChanged();
  const id = parts[2] ? decodeURIComponent(parts[2]) : null;
  const now = Date.now();

  if (!id) {
    if (req.method === 'GET') return send(res, 200, sets);
    if (req.method === 'POST') {
      const fields = pickSetFields(await readJson(req));
      checkLockOwner();
      const set = {
        title: 'Unbenanntes Lernset',
        description: '',
        cards: [],
        progress: {},
        settings: {},
        lastStudied: null,
        ...fields,
        id: newId(),
        createdAt: now,
        updatedAt: now,
      };
      sets.push(set);
      await persist();
      return send(res, 201, set);
    }
    throw httpError(405, 'Methode nicht erlaubt');
  }

  if (!sets.some((s) => s.id === id)) throw httpError(404, 'Lernset nicht gefunden');

  if (req.method === 'GET') return send(res, 200, sets.find((s) => s.id === id));

  if (req.method === 'PUT') {
    const fields = pickSetFields(await readJson(req));
    const index = sets.findIndex((s) => s.id === id);
    if (index === -1) throw httpError(404, 'Lernset nicht gefunden');
    checkLockOwner();
    const contentChanged = 'title' in fields || 'description' in fields || 'cards' in fields;
    sets[index] = { ...sets[index], ...fields, id, updatedAt: contentChanged ? now : sets[index].updatedAt };
    await persist();
    return send(res, 200, sets[index]);
  }

  if (req.method === 'DELETE') {
    checkLockOwner();
    sets = sets.filter((s) => s.id !== id);
    await persist();
    res.writeHead(204);
    return res.end();
  }

  throw httpError(405, 'Methode nicht erlaubt');
}

async function serveStatic(req, res, pathname) {
  if (req.method !== 'GET' && req.method !== 'HEAD') throw httpError(405, 'Methode nicht erlaubt');
  const rel = pathname === '/' ? 'index.html' : decodeURIComponent(pathname).replace(/^\/+/, '');
  const file = path.resolve(PUBLIC_DIR, rel);
  if (!file.startsWith(PUBLIC_DIR + path.sep)) throw httpError(403, 'Verboten');
  let data;
  try {
    data = await fsp.readFile(file);
  } catch {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    return res.end('Nicht gefunden');
  }
  res.writeHead(200, {
    'Content-Type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream',
    'Cache-Control': 'no-cache',
  });
  res.end(req.method === 'HEAD' ? undefined : data);
}

async function handleRequest(req, res) {
  try {
    // Schutz vor fremden Websites (DNS-Rebinding): nur Aufrufe über localhost zulassen.
    if (!LOCAL_HOST.test(req.headers.host || '')) throw httpError(403, 'Nur lokaler Zugriff erlaubt');
    const { pathname } = new URL(req.url, 'http://localhost');
    if (pathname === '/api' || pathname.startsWith('/api/')) await handleApi(req, res, pathname);
    else await serveStatic(req, res, pathname);
  } catch (err) {
    const status = err.status || (err instanceof URIError ? 400 : 500);
    if (status === 500) console.error(err);
    if (res.headersSent) return res.end();
    send(res, status, { error: err.expose ? err.message : 'Interner Serverfehler' });
  }
}

// ---------- Nur ein Server pro Datendatei ----------

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function readLock() {
  let raw;
  try {
    raw = fs.readFileSync(LOCK_FILE, 'utf8');
  } catch (err) {
    if (err.code === 'ENOENT') return null;
    throw err;
  }
  try {
    const { pid, port } = JSON.parse(raw);
    return { raw, pid: Number(pid) || 0, port: Number(port) || 0 };
  } catch {
    return { raw, pid: 0, port: 0 }; // wird gerade geschrieben oder ist kaputt
  }
}

let lockPort = null; // Port in unserer Sperre, sobald der Server läuft

// Trägt den Port in die Sperre ein – false, wenn sie inzwischen einem anderen Lernfluss gehört.
function writeLock(port) {
  if (readLock()?.pid !== process.pid) return false;
  const tmp = `${LOCK_FILE}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify({ pid: process.pid, port }));
  fs.renameSync(tmp, LOCK_FILE);
  lockPort = port;
  return true;
}

/**
 * Entfernt die Sperre, falls sie noch `raw` enthält. Umbenennen ist atomar: Räumen mehrere Starts zugleich
 * dieselbe verwaiste Sperre weg, bekommt sie nur einer. Wer schon die neue Sperre des Gewinners erwischt, legt sie zurück.
 */
function removeLock(raw) {
  const mine = `${LOCK_FILE}.${process.pid}.stale`;
  try {
    fs.renameSync(LOCK_FILE, mine);
  } catch (err) {
    if (err.code === 'ENOENT') return; // schon weg
    throw err;
  }
  try {
    const taken = fs.readFileSync(mine, 'utf8');
    if (taken !== raw) putLockBack(mine, taken);
  } catch {
    // Gibt es schon wieder eine neue Sperre, gilt diese. Der Besitzer der alten merkt es in writeLock
    // bzw. vor dem nächsten Speichern (checkLockOwner).
  } finally {
    fs.rmSync(mine, { force: true });
  }
}

// Legt eine versehentlich genommene Sperre zurück – nur, solange es keine neuere gibt.
function putLockBack(file, content) {
  try {
    fs.linkSync(file, LOCK_FILE);
  } catch (err) {
    if (err.code === 'EEXIST') throw err;
    // Datenträger ohne Hardlinks (z. B. exFAT): gleicher Inhalt, ebenfalls nur, wenn frei
    fs.writeFileSync(LOCK_FILE, content, { flag: 'wx' });
  }
}

// Verwaist: Ihr Lernfluss läuft nicht mehr – oder sie ist seit ein paar Sekunden leer bzw. kaputt.
function isStale(lock) {
  // Auf unserem Port kann kein anderer Lernfluss laufen (z. B. eine Sperre aus einem zurückgespielten Backup)
  if (lock.port && lock.port === lockPort) return true;
  if (lock.pid) return !isRunning(lock.pid);
  try {
    return Date.now() - fs.statSync(LOCK_FILE).mtimeMs > 5000;
  } catch {
    return false;
  }
}

/**
 * Vor jedem Speichern: Gehört die Sperre noch uns? Hat sie bei gleichzeitigen Starts ein anderer
 * Lernfluss bekommen, schreibt nur noch dieser in die Datei – sonst gingen Änderungen verloren.
 * Eine verwaiste Sperre (z. B. ihr Lernfluss ist abgestürzt) übernehmen wir wie beim Start.
 */
function checkLockOwner() {
  let lock = null;
  for (let tries = 0; tries < 3; tries++) {
    try {
      lock = readLock();
      if (!lock) {
        // Sperre verschwunden: wieder anlegen – außer, ein anderer Start war schneller
        fs.writeFileSync(LOCK_FILE, JSON.stringify({ pid: process.pid, port: lockPort }), { flag: 'wx' });
        return;
      }
      if (lock.pid === process.pid) return;
      if (!isStale(lock)) break;
      removeLock(lock.raw);
    } catch (err) {
      if (err.code !== 'EEXIST') return; // Sperre nicht lesbar: lieber speichern als gar nicht
    }
  }
  throw httpError(
    409,
    lock?.port
      ? `Lernfluss läuft jetzt unter http://localhost:${lock.port} – bitte dort weitermachen.`
      : 'Lernfluss wird gerade ein zweites Mal gestartet – bitte lade die Seite gleich neu.',
  );
}

function releaseLock() {
  try {
    const lock = readLock();
    if (lock?.pid === process.pid) removeLock(lock.raw);
  } catch {
    // Bleibt sie liegen, erkennt der nächste Start sie als verwaist.
  }
}

function isRunning(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err.code === 'EPERM';
  }
}

// Fragt den Server auf diesem Port nach seiner PID (null, wenn dort kein Lernfluss antwortet).
function ping(port) {
  return new Promise((resolve) => {
    const req = http.get({ host: '127.0.0.1', port, path: '/api/ping', agent: false }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => (body += chunk));
      res.on('error', () => resolve(null));
      res.on('end', () => {
        try {
          const info = JSON.parse(body);
          resolve(info?.app === 'lernfluss' ? info : null);
        } catch {
          resolve(null);
        }
      });
    });
    req.on('error', () => resolve(null));
    setTimeout(() => {
      req.destroy();
      resolve(null);
    }, 1500).unref();
  });
}

/**
 * Sorgt dafür, dass nur ein Server in DATA_FILE schreibt. Gibt den Port zurück, wenn dort
 * schon ein Lernfluss mit dieser Datei läuft – sonst null, dann gehört die Sperre jetzt uns.
 */
async function claimDataFile() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  let seen = null;
  let waitUntil = 0;
  for (;;) {
    try {
      fs.writeFileSync(LOCK_FILE, JSON.stringify({ pid: process.pid, port: null }), { flag: 'wx' });
      return null;
    } catch (err) {
      if (err.code !== 'EEXIST') throw err;
    }
    const lock = readLock();
    if (!lock) continue; // gerade freigegeben
    if (lock.raw !== seen) {
      seen = lock.raw;
      waitUntil = Date.now() + 5000;
    }
    const alive = lock.pid > 0 && lock.pid !== process.pid && isRunning(lock.pid);
    if (alive && lock.port && (await ping(lock.port))?.pid === lock.pid) return lock.port;
    // Der andere startet oder beendet sich gerade (oder schreibt die Sperre): kurz warten.
    if ((alive || !lock.pid) && Date.now() < waitUntil) {
      await sleep(150);
      continue;
    }
    // Verwaiste Sperre (Absturz o. Ä.) übernehmen – aber nur, wenn sie inzwischen niemand erneuert hat.
    removeLock(lock.raw);
  }
}

// ---------- Start ----------

let servers = [];
let stopping = false;

function openBrowser(url) {
  const [cmd, args] =
    process.platform === 'darwin' ? ['open', [url]]
    : process.platform === 'win32' ? ['cmd', ['/c', 'start', '', url]]
    : ['xdg-open', [url]];
  try {
    spawn(cmd, args, { stdio: 'ignore', detached: true }).on('error', () => {}).unref();
  } catch {
    // Browser lässt sich nicht öffnen – die Adresse steht ja im Terminal.
  }
}

// Lauscht dort schon ein anderes Programm – auch eines, das auf allen Adressen lauscht?
function isTaken(port, host) {
  return new Promise((resolve) => {
    const socket = net.connect(port, host, () => {
      resolve(true);
      socket.end(); // höflich schließen, damit das andere Programm keinen Verbindungsabbruch sieht
    });
    socket.resume();
    socket.on('error', () => resolve(false));
    socket.setTimeout(1000, () => {
      resolve(true);
      socket.destroy();
    });
  });
}

function listenOn(port, host) {
  return new Promise((resolve, reject) => {
    const server = http.createServer(handleRequest);
    server.once('error', reject);
    server.listen(port, host, () => {
      server.off('error', reject);
      resolve(server);
    });
  });
}

// Belegt den Port auf 127.0.0.1 und ::1, damit http://localhost:PORT sicher bei Lernfluss landet.
// Leere Liste, wenn ihn schon ein anderes Programm nutzt.
async function listenOnLoopback(port) {
  if ((await isTaken(port, '127.0.0.1')) || (await isTaken(port, '::1'))) return [];
  const started = [];
  for (const host of ['127.0.0.1', '::1']) {
    try {
      started.push(await listenOn(port, host));
    } catch (err) {
      // Rechner ohne IPv6: 127.0.0.1 genügt, der Browser weicht von ::1 darauf aus.
      if (host === '::1' && err.code !== 'EADDRINUSE') continue;
      for (const server of started) server.close();
      if (err.code === 'EADDRINUSE') return [];
      throw err;
    }
  }
  return started;
}

// Belegt den ersten freien Port ab BASE_PORT (0, wenn alle belegt sind).
async function listenOnFreePort() {
  for (let port = BASE_PORT; port <= BASE_PORT + PORT_TRIES; port++) {
    servers = await listenOnLoopback(port);
    if (servers.length) return port;
  }
  return 0;
}

// Gibt den Port frei und trennt auch offene Verbindungen – dieser Server darf nichts mehr beantworten.
function closeServers() {
  const closed = servers.map((server) => new Promise((resolve) => server.close(resolve)));
  for (const server of servers) server.closeAllConnections?.(); // gibt es ab Node 18.2
  servers = [];
  return Promise.all(closed);
}

async function stop(signal) {
  if (stopping) process.exit(1); // zweites Ctrl + C: sofort beenden
  stopping = true;
  // Nach dem Schließen des Terminal-Fensters (SIGHUP) gibt es nichts mehr anzuzeigen.
  if (signal !== 'SIGHUP') console.log('\n  Bis bald! 👋\n');
  for (const server of servers) server.close();
  await writeQueue.catch(() => {});
  process.exit(0);
}

for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(signal, () => stop(signal));
process.on('exit', releaseLock);

async function main() {
  for (;;) {
    const runningPort = await claimDataFile();
    if (runningPort) {
      const url = `http://localhost:${runningPort}`;
      console.log('');
      console.log(`  📚  Lernfluss läuft bereits unter ${url}`);
      if (OPEN_BROWSER) console.log('     Die App öffnet sich im Browser – dieses Fenster kannst du schließen.');
      console.log('');
      if (OPEN_BROWSER) openBrowser(url);
      return;
    }

    fileStamp = stampOf(DATA_FILE); // vor dem Lesen: Ändert sie sich dazwischen, lädt der nächste Zugriff neu
    sets = loadSets();
    const port = await listenOnFreePort();
    if (!port) {
      console.error(`Server konnte nicht starten: Die Ports ${BASE_PORT} bis ${BASE_PORT + PORT_TRIES} sind belegt.`);
      process.exitCode = 1;
      return;
    }
    // Hat bei gleichzeitigen Starts ein anderer Lernfluss die Sperre bekommen, gilt dessen Server.
    if (!writeLock(port)) {
      await closeServers();
      continue;
    }

    for (const server of servers) server.on('error', (err) => console.error(err));
    const url = `http://localhost:${port}`;
    console.log('');
    console.log('  📚  Lernfluss läuft!');
    console.log('');
    console.log(`  →  ${url}`);
    if (port !== BASE_PORT) console.log(`     (Port ${BASE_PORT} ist belegt.)`);
    console.log(`     Deine Daten: ${DATA_FILE}`);
    console.log('     Beenden mit Ctrl + C');
    console.log('');
    if (OPEN_BROWSER) openBrowser(url);
    return;
  }
}

main().catch((err) => {
  console.error(`Server konnte nicht starten: ${err.message}`);
  process.exit(1);
});
