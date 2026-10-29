// StudyMate-Server: liefert die App aus public/ und den gemeinsamen Code aus shared/,
// dazu die Anmeldung (/api/auth/*, Better Auth) und die eigene API (/api/*).
// Aufbau wie der Lernfluss-Server (node:http, ohne Framework), aber als eigener Prozess:
// Lernfluss bleibt unverändert. StudyMate lauscht nur an der Loopback-Adresse und nie
// auf den Ports 3000–3010, die Lernfluss für sich braucht.
//
// Start: node server.js   (Port über STUDYMATE_PORT, Standard 4100)
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { fromNodeHeaders } from 'better-auth/node';
import { matchRoute } from './shared/routes.js';
import { CLIENT_IP_HEADER, createAuth } from './server/auth.js';
import { readConfig } from './server/config.js';
import { migrate, openDatabase } from './server/db.js';
import { cleanupGuests, moveGuestData } from './server/guests.js';
import { createDevMailer } from './server/mailer.js';
import { MIGRATIONS } from './server/migrations.js';
import { loadAuthSecret } from './server/secret.js';

const APP_DIR = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(APP_DIR, 'public');
const SHARED_DIR = path.join(APP_DIR, 'shared');
const INDEX_FILE = path.join(PUBLIC_DIR, 'index.html');
const GUEST_CLEANUP_INTERVAL_MS = 6 * 60 * 60_000;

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
 * @param {http.ServerResponse} res
 * @param {number} status
 * @param {string} text
 */
function sendText(res, status, text) {
  res.writeHead(status, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(text);
}

/**
 * @param {http.ServerResponse} res
 * @param {number} status
 * @param {unknown} data
 */
function sendJson(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': MIME['.json'],
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
  });
  res.end(body);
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
 * @param {{ publicDir: string, sharedDir: string }} [roots] austauschbar für Tests
 * @returns {string | 'forbidden' | null}
 */
export function resolveStatic(pathname, roots = { publicDir: PUBLIC_DIR, sharedDir: SHARED_DIR }) {
  const [root, rel] = pathname.startsWith('/shared/')
    ? [roots.sharedDir, pathname.slice('/shared/'.length)]
    : [roots.publicDir, pathname.slice(1)];
  if (rel === '') return null;
  const file = path.join(root, rel);
  if (!file.startsWith(root + path.sep)) return 'forbidden';
  // Keine versteckten Dateien und nur bekannte Dateitypen
  if (rel.split('/').some((segment) => segment.startsWith('.'))) return null;
  if (!(path.extname(file) in MIME)) return null;
  try {
    // Symlinks nie verfolgen: Der aufgelöste Pfad muss im selben Ordner liegen
    if (!fs.statSync(file).isFile()) return null;
    const real = fs.realpathSync.native(file);
    return real.startsWith(fs.realpathSync.native(root) + path.sep) ? file : 'forbidden';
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
 * Schutz eigener API-Routen gegen fremde Websites (CSRF): Bei allem ausser GET/HEAD muss
 * ein Origin-Header mitkommen und zur App gehören. Anders als in Lernfluss ist er Pflicht.
 * @param {http.IncomingMessage} req
 * @param {string[]} trustedOrigins
 */
export function isSameOriginWrite(req, trustedOrigins) {
  if (req.method === 'GET' || req.method === 'HEAD') return true;
  const origin = req.headers.origin;
  return typeof origin === 'string' && trustedOrigins.includes(origin);
}

/**
 * @typedef {object} AppContext
 * @property {Awaited<ReturnType<typeof createAuth>>['auth']} auth
 * @property {(req: http.IncomingMessage, res: http.ServerResponse) => Promise<void>} authHandler
 * @property {import('./server/mailer.js').Mailer} mailer
 * @property {string[]} trustedOrigins
 * @property {string} canonicalHost z. B. 127.0.0.1:4100
 * @property {string} origin z. B. http://127.0.0.1:4100
 */

/**
 * Eigene API unter /api/ (ausser /api/auth/).
 * @param {AppContext} app
 * @param {http.IncomingMessage} req
 * @param {http.ServerResponse} res
 * @param {URL} url
 */
async function handleApi(app, req, res, url) {
  if (!isSameOriginWrite(req, app.trustedOrigins)) return sendJson(res, 403, { error: 'forbidden_origin' });

  if (url.pathname === '/api/session') {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.setHeader('Allow', 'GET, HEAD');
      return sendJson(res, 405, { error: 'method_not_allowed' });
    }
    const session = await app.auth.api.getSession({ headers: fromNodeHeaders(req.headers) });
    // Das Feld isAnonymous ergänzt das Plugin anonymous; die Typen von Better Auth kennen es hier nicht
    const isGuest = Boolean(session && /** @type {{ isAnonymous?: boolean | null }} */ (session.user).isAnonymous);
    const user = session ? { isGuest, email: isGuest ? null : session.user.email } : null;
    return sendJson(res, 200, { user, mailDelivery: app.mailer.delivery });
  }
  return sendJson(res, 404, { error: 'not_found' });
}

/**
 * @param {AppContext} app
 * @returns {(req: http.IncomingMessage, res: http.ServerResponse) => Promise<void>}
 */
export function createRequestHandler(app) {
  return async (req, res) => {
    for (const [name, value] of Object.entries(SECURITY_HEADERS)) res.setHeader(name, value);
    try {
      const host = (req.headers.host ?? '').toLowerCase();
      if (!LOCAL_HOST_HEADER.test(host)) return sendText(res, 403, 'Forbidden');
      // Nur eine Adresse: Cookies gelten pro Host. localhost und [::1] leiten auf die kanonische
      // Adresse um; schreibende Anfragen über eine andere Adresse werden abgelehnt.
      if (host !== app.canonicalHost) {
        if (req.method !== 'GET' && req.method !== 'HEAD') return sendText(res, 403, 'Forbidden');
        const target = (req.url ?? '/').startsWith('/') ? req.url ?? '/' : '/';
        res.writeHead(308, { Location: `${app.origin}${target}`, 'Cache-Control': 'no-store' });
        return void res.end();
      }

      // Better Auth liest die IP nur aus Headern: Wert des Clients verwerfen, eigenen aus der Verbindung setzen
      delete req.headers[CLIENT_IP_HEADER];
      req.headers[CLIENT_IP_HEADER] = req.socket.remoteAddress ?? '';

      /** @type {URL} */
      let url;
      try {
        url = new URL(req.url ?? '/', 'http://localhost');
      } catch {
        return sendText(res, 400, 'Bad Request');
      }
      if (url.pathname.startsWith('/api/auth/')) return await app.authHandler(req, res);
      if (url.pathname === '/api' || url.pathname.startsWith('/api/')) return await handleApi(app, req, res, url);

      if (req.method !== 'GET' && req.method !== 'HEAD') {
        res.setHeader('Allow', 'GET, HEAD');
        return sendText(res, 405, 'Method Not Allowed');
      }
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
      console.error('Fehler bei', req.method, req.url?.split('?')[0], error instanceof Error ? error.message : error);
      if (!res.headersSent) sendText(res, 500, 'Internal Server Error');
      else res.destroy();
    }
  };
}

/**
 * @param {http.Server} server
 * @param {number} port
 * @param {string} host
 */
function listen(server, port, host) {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => resolve(undefined));
  });
}

/**
 * Startet StudyMate: Datenbank, Anmeldung, HTTP-Server.
 * @param {import('./server/config.js').Config} config
 * @param {{ mailer?: import('./server/mailer.js').Mailer }} [overrides] für Tests
 */
export async function startServer(config, overrides = {}) {
  const mailer = overrides.mailer ?? (config.mode === 'development' ? createDevMailer({ outboxFile: config.devOutbox }) : null);
  if (!mailer) throw new Error('Im Betrieb fehlt der Mailversand; er kommt mit dem Schritt «Betrieb im Netz».');
  const secret = loadAuthSecret(config);
  const db = openDatabase(config.dbFile);
  migrate(db, MIGRATIONS);

  /** @type {((req: http.IncomingMessage, res: http.ServerResponse) => Promise<void>) | null} */
  let handler = null;
  const server = http.createServer((req, res) => {
    if (handler) return void handler(req, res);
    res.writeHead(503, { 'Content-Type': 'text/plain; charset=utf-8', 'Retry-After': '1' });
    res.end('StudyMate startet gerade.');
  });
  await listen(server, config.port, config.host);

  const address = server.address();
  const port = typeof address === 'object' && address ? address.port : config.port;
  const host = config.host === '::1' ? '[::1]' : '127.0.0.1';
  const origin = `http://${host}:${port}`;
  const trustedOrigins = [origin];

  const { auth, handler: authHandler } = await createAuth({
    db, origin, trustedOrigins, secret, mailer,
    onGuestLinked: (guestId, userId) => moveGuestData(db, guestId, userId),
  });
  handler = createRequestHandler({ auth, authHandler, mailer, trustedOrigins, origin, canonicalHost: `${host}:${port}` });

  cleanupGuests(db);
  const cleanupTimer = setInterval(() => cleanupGuests(db), GUEST_CLEANUP_INTERVAL_MS);
  cleanupTimer.unref();
  server.on('close', () => {
    clearInterval(cleanupTimer);
    db.close();
  });
  return { server, origin, db, auth };
}

async function main() {
  // Neue Dateien (Datenbank, Secret, Outbox) nur für dich lesbar
  process.umask(0o077);
  const config = readConfig(process.env);
  const { server, origin } = await startServer(config);
  console.log(`StudyMate läuft unter ${origin}`);
  if (config.mode === 'development') {
    console.log('  Entwicklungsmodus: Anmeldelinks erscheinen hier im Terminal, es werden keine Mails verschickt.');
  }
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
