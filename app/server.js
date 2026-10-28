// StudyMate-Server: liefert die App aus public/ und den gemeinsamen Code aus shared/.
// Aufbau wie der Lernfluss-Server (node:http, ohne Framework), aber als eigener Prozess:
// Lernfluss bleibt unverändert. StudyMate lauscht nur an der Loopback-Adresse und nie
// auf den Ports 3000–3010, die Lernfluss für sich braucht.
//
// Start: node server.js   (Port über STUDYMATE_PORT, Standard 4100)
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { matchRoute } from './shared/routes.js';

const APP_DIR = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(APP_DIR, 'public');
const SHARED_DIR = path.join(APP_DIR, 'shared');
const INDEX_FILE = path.join(PUBLIC_DIR, 'index.html');

export const DEFAULT_PORT = 4100;
export const DEFAULT_HOST = '127.0.0.1';
const LERNFLUSS_PORTS = { first: 3000, last: 3010 };
const LOOPBACK_HOSTS = ['127.0.0.1', '::1', 'localhost'];
// Host-Header nur von der eigenen Maschine (Schutz gegen DNS-Rebinding, wie in Lernfluss)
const LOCAL_HOST_HEADER = /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i;

/** @type {Record<string, string>} */
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
};

// Strenge Regeln für den Browser: keine Inline-Skripte, keine fremden Quellen,
// HTML nur über die Trusted-Types-Richtlinie aus public/js/html.js.
export const SECURITY_HEADERS = {
  'Content-Security-Policy': [
    "default-src 'self'",
    "script-src 'self'",
    "style-src 'self'",
    "img-src 'self' data:",
    "font-src 'self'",
    "connect-src 'self'",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'self'",
    "frame-ancestors 'none'",
    "require-trusted-types-for 'script'",
    'trusted-types studymate-html',
  ].join('; '),
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'X-Frame-Options': 'DENY',
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Resource-Policy': 'same-origin',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=()',
};

/**
 * Liest Port und Adresse aus der Umgebung und prüft sie.
 * @param {Record<string, string | undefined>} env
 * @returns {{ port: number, host: string }}
 */
export function readConfig(env) {
  const port = env.STUDYMATE_PORT === undefined ? DEFAULT_PORT : Number(env.STUDYMATE_PORT);
  if (!Number.isInteger(port) || port < 0 || port > 65_535) {
    throw new Error(`STUDYMATE_PORT ist kein gültiger Port: ${env.STUDYMATE_PORT}`);
  }
  if (port >= LERNFLUSS_PORTS.first && port <= LERNFLUSS_PORTS.last) {
    throw new Error(`Port ${port} gehört Lernfluss (${LERNFLUSS_PORTS.first}–${LERNFLUSS_PORTS.last}). Bitte einen anderen wählen.`);
  }
  const host = env.STUDYMATE_HOST ?? DEFAULT_HOST;
  if (!LOOPBACK_HOSTS.includes(host)) {
    throw new Error(`StudyMate lauscht vorerst nur lokal (${LOOPBACK_HOSTS.join(', ')}), nicht an ${host}.`);
  }
  return { port, host };
}

/**
 * @param {http.ServerResponse} res
 * @param {number} status
 * @param {string} text
 */
function sendText(res, status, text) {
  res.writeHead(status, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(text);
}

/**
 * Die App-Seite; der Router im Browser zeichnet den Inhalt.
 * @param {http.IncomingMessage} req
 * @param {http.ServerResponse} res
 * @param {number} status
 */
function sendApp(req, res, status) {
  const body = fs.readFileSync(INDEX_FILE);
  res.writeHead(status, {
    'Content-Type': MIME['.html'],
    'Content-Length': body.length,
    'Cache-Control': 'no-store',
  });
  res.end(req.method === 'HEAD' ? undefined : body);
}

/**
 * Findet eine statische Datei zu einem Pfad: /shared/… aus shared/, alles andere aus public/.
 * @param {string} pathname bereits dekodiert
 * @returns {string | 'forbidden' | null}
 */
export function resolveStatic(pathname) {
  const [root, rel] = pathname.startsWith('/shared/')
    ? [SHARED_DIR, pathname.slice('/shared/'.length)]
    : [PUBLIC_DIR, pathname.slice(1)];
  if (rel === '') return null;
  const file = path.join(root, rel);
  if (!file.startsWith(root + path.sep)) return 'forbidden';
  // Keine versteckten Dateien und nur bekannte Dateitypen
  if (rel.split('/').some((segment) => segment.startsWith('.'))) return null;
  if (!(path.extname(file) in MIME)) return null;
  try {
    return fs.statSync(file).isFile() ? file : null;
  } catch {
    return null;
  }
}

/**
 * @param {http.IncomingMessage} req
 * @param {http.ServerResponse} res
 * @param {string} file
 */
function sendFile(req, res, file) {
  const body = fs.readFileSync(file);
  res.writeHead(200, {
    'Content-Type': MIME[path.extname(file)],
    'Content-Length': body.length,
    'Cache-Control': 'no-cache',
  });
  res.end(req.method === 'HEAD' ? undefined : body);
}

/**
 * @param {http.IncomingMessage} req
 * @param {http.ServerResponse} res
 */
export function handleRequest(req, res) {
  for (const [name, value] of Object.entries(SECURITY_HEADERS)) res.setHeader(name, value);
  try {
    if (!LOCAL_HOST_HEADER.test(req.headers.host ?? '')) return sendText(res, 403, 'Forbidden');
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.setHeader('Allow', 'GET, HEAD');
      return sendText(res, 405, 'Method Not Allowed');
    }

    const url = new URL(req.url ?? '/', 'http://localhost');
    let pathname;
    try {
      pathname = decodeURIComponent(url.pathname);
    } catch {
      return sendText(res, 400, 'Bad Request');
    }
    if (pathname.includes('\0') || pathname.includes('\\')) return sendText(res, 400, 'Bad Request');

    if (matchRoute(pathname)) return sendApp(req, res, 200);

    const file = resolveStatic(pathname);
    if (file === 'forbidden') return sendText(res, 403, 'Forbidden');
    if (file) return sendFile(req, res, file);

    // Seitenpfade ohne Dateiendung: App mit echter 404, damit der Router «Page not found» zeigt
    if (path.extname(pathname) === '') return sendApp(req, res, 404);
    return sendText(res, 404, 'Not Found');
  } catch (error) {
    console.error('Fehler bei', req.method, req.url, error);
    if (!res.headersSent) sendText(res, 500, 'Internal Server Error');
    else res.destroy();
  }
}

/**
 * Startet den Server.
 * @param {{ port: number, host: string }} config
 * @returns {Promise<http.Server>}
 */
export function startServer({ port, host }) {
  const server = http.createServer(handleRequest);
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => resolve(server));
  });
}

async function main() {
  const config = readConfig(process.env);
  const server = await startServer(config);
  const address = server.address();
  const port = typeof address === 'object' && address ? address.port : config.port;
  const shownHost = config.host.includes(':') ? `[${config.host}]` : config.host;
  console.log(`StudyMate läuft unter http://${shownHost}:${port}`);
  const stop = () => server.close(() => process.exit(0));
  process.on('SIGTERM', stop);
  process.on('SIGINT', stop);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  });
}
