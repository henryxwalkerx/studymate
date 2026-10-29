// Eigene API unter /api/ (die Anmeldung unter /api/auth/ beantwortet Better Auth).
// Schreibzugriffe verlangen die eigene Origin (CSRF) und JSON; Antworten sind nie zwischengespeichert.
import { createHash } from 'node:crypto';
import { fromNodeHeaders } from 'better-auth/node';
import { isValidExamDate } from '../shared/exam-date.js';
import { officialModuleUrl } from './modules/catalog.js';
import { getExamDate, getModule, listMyModules, setExamDate, touchMyModule } from './modules/store.js';

const MAX_JSON_BODY = 16 * 1024;
const MODULE_PATH = /^\/api\/modules\/([1-9]\d{2})$/;
const MY_MODULE_PATH = /^\/api\/my-modules\/([1-9]\d{2})$/;
const EXAM_DATE_PATH = /^\/api\/my-modules\/([1-9]\d{2})\/exam-date$/;

/**
 * @typedef {object} ApiContext
 * @property {any} auth Better-Auth-Instanz
 * @property {import('./mailer.js').Mailer} mailer
 * @property {string[]} trustedOrigins
 * @property {import('node:sqlite').DatabaseSync} db
 * @property {import('./modules/catalog.js').Catalog} catalog
 */

/**
 * Adresse zu einem noch gültigen Anmeldelink, ohne ihn einzulösen. Die Bestätigungsseite zeigt
 * damit, für welches Konto «Sign in» gilt (gegen untergeschobene Links). Wer das Token hat,
 * könnte es ohnehin einlösen; die Antwort verrät also nichts Neues.
 * Better Auth 1.7.14 speichert «magic-link:» plus SHA-256 des Tokens (base64url) als identifier.
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {unknown} token
 * @param {Date} [now]
 * @returns {string | null}
 */
export function emailForSignInLink(db, token, now = new Date()) {
  if (typeof token !== 'string' || !/^[A-Za-z0-9_-]{16,256}$/.test(token)) return null;
  const identifier = `magic-link:${createHash('sha256').update(token).digest('base64url')}`;
  const row = db.prepare('SELECT "value", "expiresAt" FROM "verification" WHERE "identifier" = ?').get(identifier);
  if (!row || typeof row.expiresAt !== 'string' || row.expiresAt <= now.toISOString()) return null;
  try {
    const value = JSON.parse(String(row.value));
    return value?.type === 'magic-link' && typeof value.email === 'string' ? value.email.trim().toLowerCase() : null;
  } catch {
    return null;
  }
}

class HttpError extends Error {
  /**
   * @param {number} status
   * @param {string} code
   */
  constructor(status, code) {
    super(code);
    this.status = status;
    this.code = code;
  }
}

/**
 * @param {import('node:http').ServerResponse} res
 * @param {number} status
 * @param {unknown} data
 */
export function sendJson(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

/**
 * Schutz eigener API-Routen gegen fremde Websites (CSRF): Bei allem ausser GET/HEAD muss
 * ein Origin-Header mitkommen und zur App gehören. Anders als in Lernfluss ist er Pflicht.
 * @param {import('node:http').IncomingMessage} req
 * @param {string[]} trustedOrigins
 */
export function isSameOriginWrite(req, trustedOrigins) {
  if (req.method === 'GET' || req.method === 'HEAD') return true;
  const origin = req.headers.origin;
  return typeof origin === 'string' && trustedOrigins.includes(origin);
}

/**
 * Liest einen kleinen JSON-Body (höchstens 16 KB, nur application/json).
 * @param {import('node:http').IncomingMessage} req
 */
async function readJsonBody(req) {
  if (!/^application\/json\s*(;|$)/i.test(req.headers['content-type'] ?? '')) throw new HttpError(415, 'unsupported_media_type');
  if (Number(req.headers['content-length'] ?? 0) > MAX_JSON_BODY) throw new HttpError(413, 'too_large');
  /** @type {Buffer[]} */
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_JSON_BODY) throw new HttpError(413, 'too_large');
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw new HttpError(400, 'invalid_json');
  }
}

/**
 * Angemeldete Person (Konto oder Gast) oder null.
 * @param {ApiContext} app
 * @param {import('node:http').IncomingMessage} req
 * @returns {Promise<{ id: string, isGuest: boolean, email: string | null } | null>}
 */
async function currentUser(app, req) {
  const session = await app.auth.api.getSession({ headers: fromNodeHeaders(req.headers) });
  if (!session) return null;
  const isGuest = Boolean(session.user.isAnonymous);
  return { id: String(session.user.id), isGuest, email: isGuest ? null : String(session.user.email) };
}

/**
 * Zustand eines Moduls für Lookup und Dashboard.
 * @param {ApiContext} app
 * @param {string} number
 */
function lookupModule(app, number) {
  const entry = app.catalog.get(number);
  if (!entry) return { state: 'unknown', entry: null, module: null };
  if (!entry.pilot) return { state: 'not_in_pilot', entry, module: null };
  const module = getModule(app.db, number, entry.version);
  return { state: module ? 'ready' : 'not_prepared', entry, module };
}

/**
 * @param {import('node:http').ServerResponse} res
 * @param {string} allowed
 */
function methodNotAllowed(res, allowed) {
  res.setHeader('Allow', allowed);
  sendJson(res, 405, { error: 'method_not_allowed' });
}

/**
 * @param {ApiContext} app
 * @param {import('node:http').IncomingMessage} req
 * @param {import('node:http').ServerResponse} res
 * @param {URL} url
 */
export async function handleApi(app, req, res, url) {
  try {
    if (!isSameOriginWrite(req, app.trustedOrigins)) return sendJson(res, 403, { error: 'forbidden_origin' });
    const isRead = req.method === 'GET' || req.method === 'HEAD';

    if (url.pathname === '/api/session') {
      if (!isRead) return methodNotAllowed(res, 'GET, HEAD');
      const user = await currentUser(app, req);
      return sendJson(res, 200, { user: user && { isGuest: user.isGuest, email: user.email }, mailDelivery: app.mailer.delivery });
    }

    // Für welche Adresse gilt dieser Link? (Token im Body, nie in der URL)
    if (url.pathname === '/api/sign-in-link') {
      if (req.method !== 'POST') return methodNotAllowed(res, 'POST');
      const body = await readJsonBody(req);
      return sendJson(res, 200, { email: emailForSignInLink(app.db, body?.token) });
    }

    let match = MODULE_PATH.exec(url.pathname);
    if (match) {
      if (!isRead) return methodNotAllowed(res, 'GET, HEAD');
      const number = match[1];
      const { state, entry, module } = lookupModule(app, number);
      const user = await currentUser(app, req);
      return sendJson(res, 200, {
        number,
        state,
        officialUrl: entry ? officialModuleUrl(number, entry.version) : null,
        catalogTitle: entry?.title ?? null,
        module: module && {
          title: module.title,
          versionLabel: module.versionLabel,
          published: module.published,
          importedAt: module.importedAt,
          objectives: module.objectives,
        },
        canSave: Boolean(user),
        examDate: user ? getExamDate(app.db, user.id, number) : null,
      });
    }

    if (url.pathname === '/api/my-modules') {
      if (!isRead) return methodNotAllowed(res, 'GET, HEAD');
      const user = await currentUser(app, req);
      const modules = user ? listMyModules(app.db, user.id) : [];
      return sendJson(res, 200, {
        modules: modules.map((item) => ({ ...item, title: app.catalog.get(item.number)?.title ?? null })),
      });
    }

    match = MY_MODULE_PATH.exec(url.pathname);
    if (match) {
      if (req.method !== 'POST') return methodNotAllowed(res, 'POST');
      const user = await currentUser(app, req);
      if (!user) return sendJson(res, 401, { error: 'not_signed_in' });
      if (lookupModule(app, match[1]).state !== 'ready') return sendJson(res, 404, { error: 'module_not_ready' });
      touchMyModule(app.db, user.id, match[1]);
      return sendJson(res, 200, { ok: true });
    }

    match = EXAM_DATE_PATH.exec(url.pathname);
    if (match) {
      if (req.method !== 'PUT') return methodNotAllowed(res, 'PUT');
      const body = await readJsonBody(req);
      const user = await currentUser(app, req);
      if (!user) return sendJson(res, 401, { error: 'not_signed_in' });
      if (lookupModule(app, match[1]).state !== 'ready') return sendJson(res, 404, { error: 'module_not_ready' });
      const examDate = body?.examDate ?? null;
      if (examDate !== null && !isValidExamDate(examDate)) return sendJson(res, 400, { error: 'invalid_exam_date' });
      setExamDate(app.db, user.id, match[1], examDate);
      return sendJson(res, 200, { examDate });
    }

    return sendJson(res, 404, { error: 'not_found' });
  } catch (error) {
    if (error instanceof HttpError) {
      if (error.status === 413) res.setHeader('Connection', 'close');
      return sendJson(res, error.status, { error: error.code });
    }
    throw error;
  }
}
