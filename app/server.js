// StudyMate-Server: liefert die App aus public/ und den gemeinsamen Code aus shared/,
// dazu die Anmeldung (/api/auth/*, Better Auth) und die eigene API (/api/*).
// Aufbau wie der Lernfluss-Server (node:http, ohne Framework), aber als eigener Prozess:
// Lernfluss bleibt unverändert. StudyMate lauscht nur an der Loopback-Adresse und nie
// auf den Ports 3000–3010, die Lernfluss für sich braucht.
//
// Start: node server.js   (Port über STUDYMATE_PORT, Standard 4100)
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { matchRoute } from './shared/routes.js';
import { handleApi } from './server/api.js';
import { CLIENT_IP_HEADER, createAuth } from './server/auth.js';
import { readConfig } from './server/config.js';
import { migrate, openDatabase, scrubDeleted } from './server/db.js';
import { cleanupExpiredLinks, cleanupGuests, cleanupJobs, moveGuestData } from './server/guests.js';
import { createApiLimits } from './server/limits.js';
import { safeLogText } from './server/log-safe.js';
import { createDevMailer, createSmtpMailer } from './server/mailer.js';
import { MIGRATIONS } from './server/migrations.js';
import { loadCatalog } from './server/modules/catalog.js';
import { loadAuthSecret } from './server/secret.js';
import { sweepOrphanFiles } from './server/sheets/store.js';
import { sheetJobHandler } from './server/sheets/process.js';
import { createAi } from './server/ai/client.js';
import { closeInterruptedGenerations, exerciseJobHandler } from './server/ai/exercises.js';
import { createJobRunner } from './server/ai/jobs.js';

const APP_DIR = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(APP_DIR, 'public');
const SHARED_DIR = path.join(APP_DIR, 'shared');
const INDEX_FILE = path.join(PUBLIC_DIR, 'index.html');
const GUEST_CLEANUP_INTERVAL_MS = 6 * 60 * 60_000;

// Host-Header nur von der eigenen Maschine (Schutz gegen DNS-Rebinding, wie in Lernfluss)
const LOCAL_HOST_HEADER = /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i;

// Solche Header könnten vom Client selbst kommen und Better Auth falsche Adressen oder Protokolle
// vorgeben: immer entfernen. Nur den einen eingestellten Header des eigenen Proxys liest clientIp().
const PROXY_HEADERS = [
  'forwarded', 'x-forwarded-for', 'x-forwarded-host', 'x-forwarded-proto', 'x-forwarded-port', 'x-real-ip',
  'cf-connecting-ip', 'cf-connecting-ipv6', 'true-client-ip',
];
/** Nur mit öffentlicher Adresse: Browser rufen sie ein halbes Jahr lang nur noch über HTTPS auf */
const HSTS = 'max-age=15552000';

/**
 * Adresse des Clients: aus dem Header des eigenen Proxys, sonst aus der Verbindung.
 * @param {http.IncomingMessage} req
 * @param {string | null} proxyIpHeader
 */
export function clientIp(req, proxyIpHeader) {
  const socketIp = req.socket.remoteAddress ?? '';
  if (!proxyIpHeader) return socketIp;
  // X-Forwarded-For ist eine Liste: Nur den letzten Eintrag hat der eigene Proxy selbst angehängt
  const last = String(req.headers[proxyIpHeader] ?? '').split(',').at(-1)?.trim() ?? '';
  return net.isIP(last) ? last : socketIp;
}

/** Danach Gelöschtes überschreiben: Gast verlassen oder Gast beim Anmelden übernommen */
const SCRUB_AFTER = new Set([
  '/api/auth/delete-anonymous-user', '/api/auth/magic-link/verify', '/api/auth/sign-in/email', '/api/auth/sign-up/email',
]);
/** Grösster Body für /api/auth/* (Better Auth liest sonst alles in den Speicher) */
const AUTH_BODY_LIMIT = 16 * 1024;

/** Die Bestätigungsseite setzt diesen Header beim Einlösen; eine Navigation kann das nicht. */
export const CONFIRM_HEADER = 'x-studymate-confirm';

/** @type {Record<string, string>} */
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.webp': 'image/webp',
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
 * @typedef {object} AppContext
 * @property {Awaited<ReturnType<typeof createAuth>>['auth']} auth
 * @property {(req: http.IncomingMessage, res: http.ServerResponse) => Promise<void>} authHandler
 * @property {import('./server/mailer.js').Mailer} mailer
 * @property {string[]} trustedOrigins
 * @property {string} canonicalHost z. B. 127.0.0.1:4100 oder studymate.example
 * @property {string} origin z. B. http://127.0.0.1:4100 oder https://studymate.example
 * @property {string | null} proxyIpHeader Header des eigenen Proxys mit der Client-IP; null = kein Proxy
 * @property {ReturnType<typeof createApiLimits> | null} limits Limits für /api/* im Netz; null = nur lokal, keine
 * @property {import('node:sqlite').DatabaseSync} db
 * @property {import('./server/modules/catalog.js').Catalog} catalog
 * @property {string} uploadsDir Ablage der Arbeitsblätter
 * @property {import('./server/ai/exercises.js').AiSettings} aiSettings KI: Client (oder null), Schalter, Budget
 * @property {{ kick: () => void }} jobs Runner der langen Arbeiten (neuer Job: gleich anfangen)
 * @property {() => number} [random] Zufall fürs Üben (Auswahl, Mischen); nur Tests und Demo setzen ihn
 */

/**
 * @param {AppContext} app
 * @returns {(req: http.IncomingMessage, res: http.ServerResponse) => Promise<void>}
 */
export function createRequestHandler(app) {
  return async (req, res) => {
    for (const [name, value] of Object.entries(SECURITY_HEADERS)) res.setHeader(name, value);
    if (app.origin.startsWith('https:')) res.setHeader('Strict-Transport-Security', HSTS);
    try {
      const host = (req.headers.host ?? '').toLowerCase();
      if (host !== app.canonicalHost && !LOCAL_HOST_HEADER.test(host)) return sendText(res, 403, 'Forbidden');
      // Nur Pfade als Anfrageziel (keine absoluten URLs wie «GET http://…/api/auth/…»)
      if (!(req.url ?? '/').startsWith('/')) return sendText(res, 400, 'Bad Request');
      // Nur eine Adresse: Cookies gelten pro Host. localhost und [::1] leiten auf die kanonische
      // Adresse um; schreibende Anfragen über eine andere Adresse werden abgelehnt.
      if (host !== app.canonicalHost) {
        if (req.method !== 'GET' && req.method !== 'HEAD') return sendText(res, 403, 'Forbidden');
        const target = (req.url ?? '/').startsWith('/') ? req.url ?? '/' : '/';
        res.writeHead(308, { Location: `${app.origin}${target}`, 'Cache-Control': 'no-store' });
        return void res.end();
      }

      // Better Auth liest die IP nur aus Headern: Wert des Clients verwerfen, eigenen aus der Verbindung setzen
      const ip = clientIp(req, app.proxyIpHeader);
      delete req.headers[CLIENT_IP_HEADER];
      for (const name of PROXY_HEADERS) delete req.headers[name];
      req.headers[CLIENT_IP_HEADER] = ip;

      /** @type {URL} */
      let url;
      try {
        url = new URL(req.url ?? '/', 'http://localhost');
      } catch {
        return sendText(res, 400, 'Bad Request');
      }
      if (url.pathname.startsWith('/api/') && app.limits
        && !app.limits.allow({ ip, cookie: req.headers.cookie, pathname: url.pathname, method: req.method })) {
        res.writeHead(429, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'Retry-After': '10', Connection: 'close' });
        return void res.end(JSON.stringify({ error: 'too_many_requests', code: 'TOO_MANY_REQUESTS' }));
      }
      if (url.pathname.startsWith('/api/auth/')) {
        res.setHeader('Cache-Control', 'no-store');
        const refusal = refuseAuthRequest(req, url, app.origin);
        if (refusal) {
          res.writeHead(refusal.status, { 'Content-Type': 'application/json; charset=utf-8', Connection: 'close' });
          return void res.end(JSON.stringify({ code: refusal.code }));
        }
        await app.authHandler(req, res);
        // «Leave guest mode» und Anmelden (Better Auth löscht dabei einen übernommenen Gast):
        // Gelöschtes wirklich überschreiben, auch in der -wal-Datei
        if (SCRUB_AFTER.has(url.pathname)) scrubDeleted(app.db);
        return;
      }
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
      console.error('Fehler bei', safeLogText(req.method), safeLogText(req.url?.split('?')[0] ?? ''), safeLogText(error));
      if (!res.headersSent) sendText(res, 500, 'Internal Server Error');
      else res.destroy();
    }
  };
}

/**
 * Riegel vor Better Auth. Gibt einen Grund zurück, wenn die Anfrage nicht weiter darf.
 * @param {http.IncomingMessage} req
 * @param {URL} url
 * @param {string} origin
 * @returns {{ status: number, code: string } | null}
 */
export function refuseAuthRequest(req, url, origin) {
  // Nur die eigenen Seiten: Browser melden fremde Seiten, Bilder, Formulare und Navigationen
  // über Sec-Fetch-Site. Ohne den Header (Werkzeuge, Tests) entscheiden die Regeln darunter.
  const site = req.headers['sec-fetch-site'];
  if (site !== undefined && site !== 'same-origin') return { status: 403, code: 'CROSS_SITE_REQUEST' };
  // Pfade mit Parametern deckt disabledPaths von Better Auth nicht ab: hier abweisen (ungenutzt)
  // (/reset-password selbst ist offen, nur die Weiterleitung /reset-password/:token nicht)
  if (/^\/api\/auth\/((callback|delete-user|verify-email)(\/|$)|reset-password\/)/.test(url.pathname)) return { status: 404, code: 'NOT_FOUND' };
  if (req.headers['transfer-encoding'] !== undefined) return { status: 411, code: 'LENGTH_REQUIRED' };
  if (Number(req.headers['content-length'] ?? 0) > AUTH_BODY_LIMIT) return { status: 413, code: 'BODY_TOO_LARGE' };
  // Schreiben nur mit eigener Origin (verhindert auch, dass eine fremde Seite einen Gast aufzwingt)
  if (req.method !== 'GET' && req.method !== 'HEAD' && req.headers.origin !== origin) {
    return { status: 403, code: 'INVALID_ORIGIN' };
  }
  // Login-CSRF: Ein Link wird nur per fetch der Bestätigungsseite eingelöst, nie als Navigation.
  // Mit callbackURL antwortet Better Auth per Weiterleitung, sonst mit dem Session-Token als JSON.
  if (url.pathname === '/api/auth/magic-link/verify'
    && (req.headers[CONFIRM_HEADER] !== '1' || !url.searchParams.get('callbackURL'))) {
    return { status: 403, code: 'CONFIRMATION_REQUIRED' };
  }
  return null;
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
 * Startet StudyMate: Datenbank, Anmeldung, HTTP-Server, Runner für KI-Jobs.
 * @param {import('./server/config.js').Config} config
 * @param {{ mailer?: import('./server/mailer.js').Mailer, random?: () => number, authClassLimit?: number,
 *   ai?: import('./server/ai/client.js').Ai | null, aiSettings?: Partial<import('./server/ai/exercises.js').AiSettings>,
 *   startJobs?: boolean }} [overrides]
 *   für Tests und Demo; authClassLimit nur für die Browser-Prüfung (alle Tests von einer IP); ai: ein
 *   KI-Ersatz mit aufgezeichneten Antworten; startJobs false: kein Takt und keine Wiederaufnahme beim
 *   Start, Jobs laufen nur über kick() oder drain() (Tests)
 */
export async function startServer(config, overrides = {}) {
  const smtpMailer = !overrides.mailer && config.smtp ? createSmtpMailer(config.smtp) : null;
  const mailer = overrides.mailer ?? smtpMailer ?? (config.mode === 'development' ? createDevMailer({ outboxFile: config.devOutbox }) : null);
  if (!mailer) throw new Error('Im Betrieb fehlt der Mailversand: STUDYMATE_SMTP_HOST, STUDYMATE_SMTP_USER und STUDYMATE_SMTP_PASS setzen.');
  const secret = loadAuthSecret(config);
  const db = openDatabase(config.dbFile);
  migrate(db, MIGRATIONS);
  // Reste abgebrochener Uploads und Dateien gelöschter Konten (vor dem ersten Upload)
  sweepOrphanFiles(db, config.uploadsDir);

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
  // Mit öffentlicher Adresse zeigen Links, Cookies und Origin-Prüfung auf sie; gelauscht wird weiter nur lokal
  const origin = config.publicUrl ?? `http://${host}:${port}`;
  const canonicalHost = config.publicUrl ? new URL(config.publicUrl).host : `${host}:${port}`;
  const trustedOrigins = [origin];

  const { auth, handler: authHandler } = await createAuth({
    db, origin, trustedOrigins, secret, mailer, classLimit: overrides.authClassLimit,
    onGuestLinked: (guestId, userId) => {
      moveGuestData(db, guestId, userId);
      scrubDeleted(db);
    },
  });
  const catalog = loadCatalog(config.catalogFile);
  if (catalog.size === 0) {
    console.warn(`Kein Modulkatalog unter ${config.catalogFile}: Module lassen sich nicht nachschlagen. Zuerst: node tools/build-catalog.js`);
  }
  // KI nur mit Key (oder einem Ersatz in Tests); ohne sagt die Oberfläche das ehrlich
  /** @type {import('./server/ai/exercises.js').AiSettings} */
  const aiSettings = {
    ai: overrides.ai !== undefined ? overrides.ai : (config.aiApiKey ? createAi({ apiKey: config.aiApiKey }) : null),
    off: config.aiOff,
    mbkConsent: config.mbkAiConsent,
    dailyBudgetUsd: config.aiDailyBudgetUsd,
    moduleExercises: config.aiModuleExercises,
    ...overrides.aiSettings,
  };
  // Reservierungen eines abgestürzten Laufs abschliessen (Kosten bleiben, sicher ist sicher)
  closeInterruptedGenerations(db);
  const jobs = createJobRunner({
    db,
    handlers: { generate: exerciseJobHandler(db, aiSettings), sheet: sheetJobHandler(db, aiSettings, config.uploadsDir) },
    onError: (error, job) => console.error('Job', job.id, safeLogText(job.kind), safeLogText(error)),
  });
  if (overrides.startJobs !== false) jobs.start();
  handler = createRequestHandler({
    auth, authHandler, mailer, trustedOrigins, origin, canonicalHost, proxyIpHeader: config.proxyIpHeader,
    limits: config.publicUrl ? createApiLimits() : null, db, catalog,
    uploadsDir: config.uploadsDir, aiSettings, jobs, random: overrides.random,
  });

  const cleanup = () => {
    cleanupGuests(db);
    cleanupExpiredLinks(db);
    cleanupJobs(db);
  };
  cleanup();
  const cleanupTimer = setInterval(cleanup, GUEST_CLEANUP_INTERVAL_MS);
  cleanupTimer.unref();
  server.on('close', () => {
    clearInterval(cleanupTimer);
    void jobs.stop().finally(() => db.close());
  });
  return { server, origin, db, auth, jobs, aiSettings, smtpMailer };
}

async function main() {
  // Neue Dateien (Datenbank, Secret, Outbox) nur für dich lesbar
  process.umask(0o077);
  const config = readConfig(process.env);
  const { server, origin, smtpMailer } = await startServer(config);
  console.log(`StudyMate läuft unter ${origin}`);
  if (smtpMailer) {
    // Zugangsdaten gleich prüfen, ohne auf den Anbieter zu warten: StudyMate läuft auch ohne ihn
    smtpMailer.verify().then(
      () => console.log('  Mailversand: Anmeldung beim Mailanbieter hat geklappt.'),
      (error) => console.error('  Mailversand funktioniert nicht, STUDYMATE_SMTP_* prüfen:', safeLogText(error)),
    );
  } else {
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
