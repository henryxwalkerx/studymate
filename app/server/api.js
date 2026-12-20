// Eigene API unter /api/ (die Anmeldung unter /api/auth/ beantwortet Better Auth).
// Schreibzugriffe verlangen die eigene Origin (CSRF) und JSON; Antworten sind nie zwischengespeichert.
import fs from 'node:fs';
import { pipeline } from 'node:stream';
import { fromNodeHeaders } from 'better-auth/node';
import { z } from 'zod';
import { isValidExamDate } from '../shared/exam-date.js';
import { MAX_SHEET_BYTES, cleanSheetName, kindFromName } from '../shared/sheets.js';
import { zurichDay } from '../shared/progress.js';
import { officialModuleUrl } from './modules/catalog.js';
import { emailForSignInLink } from './sign-in-links.js';
import { getExamDate, getModule, listMyModules, setExamDate, touchMyModule } from './modules/store.js';
import { moduleProgress } from './practice/progress.js';
import { questionCounts } from './practice/questions.js';
import { answerRound, findOpenRound, loadRound, roundView, startRound } from './practice/rounds.js';
import { SHEET_MIME, SheetError, deleteSheet, getSheet, listSheets, receiveSheet } from './sheets/store.js';
import { aiUsable, exerciseStatus, startExercises } from './ai/exercises.js';
import { contentCounts, moduleTerms, writtenTasks } from './study/content.js';
import { enqueueSheet, requeueSheet } from './sheets/process.js';
import { deleteUser, exportUserData } from './account.js';

const MAX_JSON_BODY = 16 * 1024;
const MODULE_PATH = /^\/api\/modules\/([1-9]\d{2})$/;
const MY_MODULE_PATH = /^\/api\/my-modules\/([1-9]\d{2})$/;
const EXAM_DATE_PATH = /^\/api\/my-modules\/([1-9]\d{2})\/exam-date$/;
const ROUNDS_PATH = '/api/practice/rounds';
const ROUND_PATH = /^\/api\/practice\/rounds\/([A-Za-z0-9_-]{22})$/;
const ANSWERS_PATH = /^\/api\/practice\/rounds\/([A-Za-z0-9_-]{22})\/answers$/;
const SHEETS_PATH = '/api/sheets';
const SHEET_PATH = /^\/api\/sheets\/([A-Za-z0-9_-]{22})$/;
const SHEET_FILE_PATH = /^\/api\/sheets\/([A-Za-z0-9_-]{22})\/file$/;
const SHEET_READ_PATH = /^\/api\/sheets\/([A-Za-z0-9_-]{22})\/read$/;
const EXERCISES_PATH = /^\/api\/modules\/([1-9]\d{2})\/exercises$/;
const STUDY_PATH = /^\/api\/modules\/([1-9]\d{2})\/study$/;
const REPORT_PATH = /^\/api\/practice\/rounds\/([A-Za-z0-9_-]{22})\/report$/;
/** So oft darf eine Person in 24 Stunden Aufgaben schreiben lassen (Quote pro Person) */
export const EXERCISE_STARTS_PER_DAY = 5;
/** So oft darf dasselbe Modul in 24 Stunden geschrieben werden, von allen zusammen: Ein Ziel, das
 * immer scheitert, kann so das gemeinsame Tagesbudget nicht aufbrauchen */
export const EXERCISE_STARTS_PER_TARGET = 3;

const DeleteAccountBody = z.object({ confirm: z.literal(true) }).strict();

const ReportBody = z.object({
  position: z.number().int().min(0).max(10_000),
  reason: z.enum(['wrong_answer', 'unclear', 'other']),
}).strict();

const ExamDateBody = z.object({ examDate: z.string().nullable() }).strict();

const StartRoundBody = z.object({
  module: z.string().regex(/^[1-9]\d{2}$/),
  objective: z.number().int().min(1).nullable().optional(),
}).strict();

const AnswerBody = z.object({
  position: z.number().int().min(0).max(10_000),
  // null: «I don't know» (zählt als falsch, die Erklärung kommt trotzdem)
  choice: z.number().int().min(0).max(3).nullable(),
  // vom Browser erzeugt (z. B. crypto.randomUUID()), eine pro Antwort
  clientId: z.string().regex(/^[A-Za-z0-9-]{8,64}$/),
}).strict();

/**
 * @typedef {object} ApiContext
 * @property {any} auth Better-Auth-Instanz
 * @property {import('./mailer.js').Mailer} mailer
 * @property {string[]} trustedOrigins
 * @property {import('node:sqlite').DatabaseSync} db
 * @property {import('./modules/catalog.js').Catalog} catalog
 * @property {string} uploadsDir Ablage der Arbeitsblätter
 * @property {import('./ai/exercises.js').AiSettings} aiSettings
 * @property {{ kick: () => void }} jobs
 * @property {() => number} [random] Zufall fürs Üben; ohne Angabe Math.random
 */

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
 * @param {import('node:http').ServerResponse} res erhält ein verlängertes Session-Cookie
 * @returns {Promise<{ id: string, isGuest: boolean, email: string | null } | null>}
 */
async function currentUser(app, req, res) {
  // Verlängert Better Auth die Session (höchstens einmal am Tag), muss das neue Cookie mit der
  // Antwort mit; sonst liefe es 7 Tage nach dem Anmelden ab, obwohl die Session noch gilt.
  const { headers, response: session } = await app.auth.api.getSession({ headers: fromNodeHeaders(req.headers), returnHeaders: true });
  for (const cookie of headers?.getSetCookie?.() ?? []) res.appendHeader('Set-Cookie', cookie);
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
  // Ohne Katalog lässt sich nichts sagen; «unknown» wäre eine Behauptung über die Nummer
  if (app.catalog.size === 0) return { state: 'no_catalog', entry: null, module: null };
  const entry = app.catalog.get(number);
  if (!entry) return { state: 'unknown', entry: null, module: null };
  if (!entry.pilot) return { state: 'not_in_pilot', entry, module: null };
  const module = getModule(app.db, number, entry.version);
  return { state: module ? 'ready' : 'not_prepared', entry, module };
}

/**
 * Content-Disposition für einen Download: ASCII-Name als Rückfall, dazu der echte Name (RFC 6266).
 * @param {string} name
 */
export function attachmentHeader(name) {
  const ascii = name.replace(/[^ -~]|["\\%]/g, '_');
  const encoded = encodeURIComponent(name).replace(/['()*]/g, (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`);
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encoded}`;
}

/** Personen, deren Upload gerade läuft: höchstens einer gleichzeitig (Platz auf der Platte) */
const uploading = new Set();

/**
 * Nimmt ein Arbeitsblatt entgegen: Der Body ist die Datei, der Name steht kodiert im Header
 * X-Sheet-Name. Name, Art und angekündigte Grösse werden geprüft, bevor ein Byte gelesen wird.
 * Abgelehnte Bodies bis 20 MiB liest Node danach selbst zu Ende: So kommt die Antwort beim
 * Browser an, statt dass die Verbindung mitten im Senden abbricht. Nur ohne Länge oder bei
 * mehr als 20 MiB wird die Verbindung geschlossen.
 * @param {ApiContext} app
 * @param {import('node:http').IncomingMessage} req
 * @param {import('node:http').ServerResponse} res
 * @param {string} userId
 * @param {{ number: string, version: number }} module
 */
async function uploadSheet(app, req, res, userId, module) {
  let rawName;
  try {
    rawName = decodeURIComponent(String(req.headers['x-sheet-name'] ?? ''));
  } catch {
    return sendJson(res, 400, { error: 'invalid_name' });
  }
  const name = cleanSheetName(rawName);
  if (!name) return sendJson(res, 400, { error: 'invalid_name' });
  const kind = kindFromName(name);
  if (!kind) return sendJson(res, 415, { error: 'unsupported_type' });
  if (req.headers['transfer-encoding'] !== undefined || req.headers['content-length'] === undefined) {
    res.setHeader('Connection', 'close');
    return sendJson(res, 411, { error: 'length_required' });
  }
  const declaredSize = Number(req.headers['content-length']);
  if (declaredSize === 0) return sendJson(res, 400, { error: 'empty' });
  if (declaredSize > MAX_SHEET_BYTES) {
    res.setHeader('Connection', 'close');
    return sendJson(res, 413, { error: 'too_large' });
  }
  if (uploading.has(userId)) return sendJson(res, 409, { error: 'upload_in_progress' });
  uploading.add(userId);
  try {
    const sheet = await receiveSheet(app.db, req, { uploadsDir: app.uploadsDir, userId, ...module, name, kind, declaredSize });
    // Lesen, zuordnen, Fragen schreiben: als Job, sobald die KI dafür bereitsteht
    if (aiUsable(app.aiSettings)) {
      enqueueSheet(app.db, { sheetId: sheet.id, userId });
      app.jobs.kick();
    }
    return sendJson(res, 201, { sheet });
  } catch (error) {
    if (error instanceof SheetError) {
      if (error.status === 413) res.setHeader('Connection', 'close');
      return sendJson(res, error.status, { error: error.code, ...error.details });
    }
    // Abgebrochen (Browser schliesst, «Cancel upload»): kein Serverfehler, die Teildatei ist weg
    if (req.destroyed || /** @type {NodeJS.ErrnoException} */ (error).code === 'ECONNRESET') return void res.destroy();
    throw error;
  } finally {
    uploading.delete(userId);
  }
}

/**
 * Datei eines Blatts, nur als Download. Eigene, strengere CSP, falls ein Browser sie doch anzeigt.
 * @param {import('node:http').IncomingMessage} req
 * @param {import('node:http').ServerResponse} res
 * @param {{ file: string, name: string, kind: import('../shared/sheets.js').SheetKind }} sheet
 */
function sendSheetFile(req, res, sheet) {
  let size;
  try {
    size = fs.statSync(sheet.file).size;
  } catch {
    return sendJson(res, 404, { error: 'sheet_not_found' });
  }
  res.writeHead(200, {
    'Content-Type': SHEET_MIME[sheet.kind],
    'Content-Length': size,
    'Content-Disposition': attachmentHeader(sheet.name),
    'Content-Security-Policy': "default-src 'none'; sandbox",
    'Cache-Control': 'no-store',
  });
  if (req.method === 'HEAD') return void res.end();
  // pipeline schliesst die Datei auch, wenn der Download abbricht
  pipeline(fs.createReadStream(sheet.file), res, () => {});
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
      const user = await currentUser(app, req, res);
      return sendJson(res, 200, {
        user: user && { isGuest: user.isGuest, email: user.email },
        mailDelivery: app.mailer.delivery,
        // Was dieser Server wirklich kann (die Startseite zeigt nur das an)
        features: { exercises: app.aiSettings.moduleExercises && aiUsable(app.aiSettings), sheets: aiUsable(app.aiSettings) },
      });
    }

    // Auskunft: alles, was StudyMate über die Person speichert, als JSON-Download (Konto oder Gast)
    if (url.pathname === '/api/account/export') {
      if (!isRead) return methodNotAllowed(res, 'GET, HEAD');
      const user = await currentUser(app, req, res);
      if (!user) return sendJson(res, 401, { error: 'not_signed_in' });
      const data = exportUserData(app.db, user.id);
      if (!data) return sendJson(res, 404, { error: 'not_found' });
      const body = JSON.stringify(data, null, 2);
      res.writeHead(200, {
        'Content-Type': 'application/json; charset=utf-8',
        'Content-Length': Buffer.byteLength(body),
        'Content-Disposition': attachmentHeader(`studymate-data-${zurichDay(new Date())}.json`),
        'Cache-Control': 'no-store',
      });
      return void res.end(req.method === 'HEAD' ? undefined : body);
    }

    // «Delete my account»: nur für Konten (Gäste: «Leave guest mode»), mit ausdrücklicher Bestätigung
    if (url.pathname === '/api/account/delete') {
      if (req.method !== 'POST') return methodNotAllowed(res, 'POST');
      const parsed = DeleteAccountBody.safeParse(await readJsonBody(req));
      if (!parsed.success) return sendJson(res, 400, { error: 'confirmation_required' });
      const user = await currentUser(app, req, res);
      if (!user) return sendJson(res, 401, { error: 'not_signed_in' });
      if (user.isGuest) return sendJson(res, 403, { error: 'account_required' });
      // Erst abmelden (Cookie weg), dann löschen; alles Weitere folgt über die Datenbank
      const { headers } = await app.auth.api.signOut({ headers: fromNodeHeaders(req.headers), returnHeaders: true });
      for (const cookie of headers?.getSetCookie?.() ?? []) res.appendHeader('Set-Cookie', cookie);
      deleteUser(app.db, app.uploadsDir, user.id);
      return sendJson(res, 200, { ok: true });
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
      const user = await currentUser(app, req, res);
      const examDate = user ? getExamDate(app.db, user.id, number) : null;
      return sendJson(res, 200, {
        number,
        state,
        officialUrl: entry ? officialModuleUrl(number, entry.version) : null,
        catalogTitle: entry?.title ?? null,
        module: module && {
          title: module.title,
          language: module.textLanguage,
          versionLabel: module.versionLabel,
          published: module.published,
          importedAt: module.importedAt,
          objectives: module.objectives,
        },
        // Fragen zum Üben (ohne Inhalte): wie viele pro Handlungsziel
        practice: module && entry ? questionCounts(app.db, { number, version: entry.version, userId: user?.id ?? null }) : null,
        canSave: Boolean(user),
        isGuest: Boolean(user?.isGuest),
        examDate,
        // Fortschritt aus dem Antwortprotokoll; Dashboard und Fortschrittsseite zeigen dieselben Zahlen
        progress: user && module && entry ? moduleProgress(app.db, {
          userId: user.id, number, version: entry.version, objectives: module.objectives.map((item) => item.number), examDate,
        }) : null,
        // Feste Inhalte (ohne Inhalte): wie viele schriftliche Aufgaben und Begriffe
        study: module && entry ? contentCounts(app.db, { number, version: entry.version }) : null,
        // KI-Aufgaben (Lookup-Schritt 3): ehrlicher Zustand mit echten Zahlen; nur, wenn dieser
        // Server Modulfragen schreiben lässt (STUDYMATE_AI_MODULE_EXERCISES)
        exercises: app.aiSettings.moduleExercises && module && entry ? exerciseStatus(app.db, app.aiSettings, {
          number, version: entry.version, objectives: module.objectives.map((item) => item.number),
        }) : null,
      });
    }

    // Schriftliche Aufgaben und Begriffe eines Moduls: fest gespeichert, ohne KI, für alle lesbar
    match = STUDY_PATH.exec(url.pathname);
    if (match) {
      if (!isRead) return methodNotAllowed(res, 'GET, HEAD');
      const number = match[1];
      const { state, entry, module } = lookupModule(app, number);
      const ready = module && entry ? { number, version: entry.version } : null;
      return sendJson(res, 200, {
        number,
        state,
        title: module?.title ?? entry?.title ?? null,
        titleLanguage: module?.textLanguage ?? 'de',
        written: ready ? writtenTasks(app.db, ready) : [],
        terms: ready ? moduleTerms(app.db, ready) : [],
      });
    }

    // KI-Aufgaben schreiben lassen oder «Try again» (nur mit Konto, F8: Gäste ohne KI-Erzeugung)
    match = EXERCISES_PATH.exec(url.pathname);
    if (match) {
      if (req.method !== 'POST') return methodNotAllowed(res, 'POST');
      await readJsonBody(req);
      const user = await currentUser(app, req, res);
      if (!user) return sendJson(res, 401, { error: 'not_signed_in' });
      if (user.isGuest) return sendJson(res, 403, { error: 'account_required' });
      if (!app.aiSettings.moduleExercises) return sendJson(res, 409, { error: 'not_offered' });
      const { state, entry, module } = lookupModule(app, match[1]);
      if (state !== 'ready' || !entry || !module) return sendJson(res, 404, { error: 'module_not_ready' });
      const objectives = module.objectives.map((item) => item.number);
      const status = exerciseStatus(app.db, app.aiSettings, { number: match[1], version: entry.version, objectives });
      if ((status.state === 'none' || status.state === 'failed') && aiUsable(app.aiSettings)) {
        const since = new Date(Date.now() - 24 * 60 * 60_000).toISOString();
        const recent = Number(app.db.prepare("SELECT count(*) AS n FROM job WHERE kind = 'generate' AND requested_by = ? AND created_at >= ?")
          .get(user.id, since)?.n);
        if (recent >= EXERCISE_STARTS_PER_DAY) return sendJson(res, 429, { error: 'quota', exercises: status });
        const forTarget = Number(app.db.prepare("SELECT count(*) AS n FROM job WHERE kind = 'generate' AND target_key = ? AND created_at >= ?")
          .get(`mv:${match[1]}:${entry.version}`, since)?.n);
        if (forTarget >= EXERCISE_STARTS_PER_TARGET) return sendJson(res, 429, { error: 'target_limit', exercises: status });
      }
      const result = startExercises(app.db, app.aiSettings, { number: match[1], version: entry.version, objectives, requestedBy: user.id });
      if (result.started) app.jobs.kick();
      return sendJson(res, result.started ? 202 : 200, { started: result.started, exercises: result.status });
    }

    // Alle Module, die sich gerade öffnen lassen (Startseite: Laufband), mit Nummer und Titel;
    // ohne Katalog ist die Liste leer.
    if (url.pathname === '/api/modules') {
      if (!isRead) return methodNotAllowed(res, 'GET, HEAD');
      const modules = [...app.catalog.keys()].sort()
        .map((number) => lookupModule(app, number).module)
        .filter((module) => module !== null)
        .map((module) => ({ number: module.number, title: module.title, language: module.textLanguage }));
      return sendJson(res, 200, { modules });
    }

    if (url.pathname === '/api/my-modules') {
      if (!isRead) return methodNotAllowed(res, 'GET, HEAD');
      const user = await currentUser(app, req, res);
      const modules = user ? listMyModules(app.db, user.id) : [];
      return sendJson(res, 200, {
        modules: modules.map((item) => {
          const { entry, module } = lookupModule(app, item.number);
          return { ...item, title: module?.title ?? entry?.title ?? null, language: module?.textLanguage ?? 'de' };
        }),
      });
    }

    match = MY_MODULE_PATH.exec(url.pathname);
    if (match) {
      if (req.method !== 'POST') return methodNotAllowed(res, 'POST');
      await readJsonBody(req);
      const user = await currentUser(app, req, res);
      if (!user) return sendJson(res, 401, { error: 'not_signed_in' });
      if (lookupModule(app, match[1]).state !== 'ready') return sendJson(res, 404, { error: 'module_not_ready' });
      touchMyModule(app.db, user.id, match[1]);
      return sendJson(res, 200, { ok: true });
    }

    match = EXAM_DATE_PATH.exec(url.pathname);
    if (match) {
      if (req.method !== 'PUT') return methodNotAllowed(res, 'PUT');
      const body = await readJsonBody(req);
      const user = await currentUser(app, req, res);
      if (!user) return sendJson(res, 401, { error: 'not_signed_in' });
      if (lookupModule(app, match[1]).state !== 'ready') return sendJson(res, 404, { error: 'module_not_ready' });
      // Genau { examDate: "JJJJ-MM-TT" | null }: ein fehlendes oder falsch geschriebenes Feld löscht nichts
      const parsed = ExamDateBody.safeParse(body);
      if (!parsed.success) return sendJson(res, 400, { error: 'invalid_body' });
      const examDate = parsed.data.examDate;
      if (examDate !== null && !isValidExamDate(examDate)) return sendJson(res, 400, { error: 'invalid_exam_date' });
      setExamDate(app.db, user.id, match[1], examDate);
      return sendJson(res, 200, { examDate });
    }

    // Üben (Konto oder Gast): Runde starten, offene Runde finden, Stand abfragen, antworten
    if (url.pathname === ROUNDS_PATH) {
      if (isRead) {
        const number = url.searchParams.get('module') ?? '';
        if (!/^[1-9]\d{2}$/.test(number)) return sendJson(res, 400, { error: 'invalid_module' });
        const user = await currentUser(app, req, res);
        if (!user) return sendJson(res, 401, { error: 'not_signed_in' });
        const { state, entry } = lookupModule(app, number);
        if (state !== 'ready' || !entry) return sendJson(res, 404, { error: 'module_not_ready' });
        return sendJson(res, 200, { round: findOpenRound(app.db, user.id, { number, version: entry.version }) });
      }
      if (req.method !== 'POST') return methodNotAllowed(res, 'GET, HEAD, POST');
      const parsed = StartRoundBody.safeParse(await readJsonBody(req));
      if (!parsed.success) return sendJson(res, 400, { error: 'invalid_body' });
      const user = await currentUser(app, req, res);
      if (!user) return sendJson(res, 401, { error: 'not_signed_in' });
      const { state, entry, module } = lookupModule(app, parsed.data.module);
      if (state !== 'ready' || !entry || !module) return sendJson(res, 404, { error: 'module_not_ready' });
      const objective = parsed.data.objective ?? null;
      if (objective !== null && !module.objectives.some((item) => item.number === objective)) {
        return sendJson(res, 400, { error: 'invalid_objective' });
      }
      const started = startRound(app.db, { userId: user.id, number: parsed.data.module, version: entry.version, objective, random: app.random });
      // 201: neue Runde; 200: offene Runde mit derselben Auswahl geht weiter, oder keine Runde (mit Grund)
      return sendJson(res, started.round && !started.resumed ? 201 : 200, started);
    }

    match = ROUND_PATH.exec(url.pathname);
    if (match) {
      if (!isRead) return methodNotAllowed(res, 'GET, HEAD');
      const user = await currentUser(app, req, res);
      if (!user) return sendJson(res, 401, { error: 'not_signed_in' });
      const round = loadRound(app.db, user.id, match[1]);
      if (!round) return sendJson(res, 404, { error: 'round_not_found' });
      return sendJson(res, 200, { round: roundView(app.db, round) });
    }

    match = ANSWERS_PATH.exec(url.pathname);
    if (match) {
      if (req.method !== 'POST') return methodNotAllowed(res, 'POST');
      const parsed = AnswerBody.safeParse(await readJsonBody(req));
      if (!parsed.success) return sendJson(res, 400, { error: 'invalid_body' });
      const user = await currentUser(app, req, res);
      if (!user) return sendJson(res, 401, { error: 'not_signed_in' });
      const { status, body } = answerRound(app.db, { userId: user.id, roundId: match[1], ...parsed.data, random: app.random });
      return sendJson(res, status, body);
    }

    // «Report a problem» zu einer beantworteten Frage einer eigenen Runde
    match = REPORT_PATH.exec(url.pathname);
    if (match) {
      if (req.method !== 'POST') return methodNotAllowed(res, 'POST');
      const parsed = ReportBody.safeParse(await readJsonBody(req));
      if (!parsed.success) return sendJson(res, 400, { error: 'invalid_body' });
      const user = await currentUser(app, req, res);
      if (!user) return sendJson(res, 401, { error: 'not_signed_in' });
      const round = loadRound(app.db, user.id, match[1]);
      if (!round) return sendJson(res, 404, { error: 'round_not_found' });
      // Nur Beantwortetes: Vorher wäre eine Meldung ein Weg, die Frage ohne Antwort zu überspringen
      const item = app.db.prepare(`
        SELECT a.question_id, q.owner_user_id FROM answer a JOIN question q ON q.id = a.question_id
        WHERE a.round_id = ? AND a.position = ? AND a.user_id = ?
      `).get(round.id, parsed.data.position, user.id);
      if (!item) return sendJson(res, 404, { error: 'not_answered' });
      // Fragen aus eigenen Blättern sind privat: keine Meldung ans Team (sie sähe den Blattinhalt)
      if (item.owner_user_id !== null) return sendJson(res, 400, { error: 'not_reportable' });
      app.db.prepare(`
        INSERT INTO report (user_id, question_id, reason, created_at) VALUES (?, ?, ?, ?)
        ON CONFLICT (user_id, question_id) DO UPDATE SET reason = excluded.reason, created_at = excluded.created_at, resolved_at = NULL
      `).run(user.id, Number(item.question_id), parsed.data.reason, new Date().toISOString());
      return sendJson(res, 200, { ok: true });
    }

    // Arbeitsblätter, nur mit Konto (Gäste laden nichts hoch): auflisten und hochladen
    if (url.pathname === SHEETS_PATH) {
      if (!isRead && req.method !== 'POST') return methodNotAllowed(res, 'GET, HEAD, POST');
      const number = url.searchParams.get('module') ?? '';
      if (!/^[1-9]\d{2}$/.test(number)) return sendJson(res, 400, { error: 'invalid_module' });
      const user = await currentUser(app, req, res);
      if (!user) return sendJson(res, 401, { error: 'not_signed_in' });
      if (user.isGuest) return sendJson(res, 403, { error: 'account_required' });
      const { state, entry } = lookupModule(app, number);
      if (state !== 'ready' || !entry) return sendJson(res, 404, { error: 'module_not_ready' });
      const module = { number, version: entry.version };
      if (isRead) {
        return sendJson(res, 200, { sheets: listSheets(app.db, user.id, number), version: entry.version, reading: aiUsable(app.aiSettings) });
      }
      return await uploadSheet(app, req, res, user.id, module);
    }

    match = SHEET_FILE_PATH.exec(url.pathname);
    if (match) {
      if (!isRead) return methodNotAllowed(res, 'GET, HEAD');
      const user = await currentUser(app, req, res);
      if (!user) return sendJson(res, 401, { error: 'not_signed_in' });
      // Fremde, unbekannte und Gast-Anfragen sehen gleich aus
      const sheet = user.isGuest ? null : getSheet(app.db, app.uploadsDir, user.id, match[1]);
      if (!sheet) return sendJson(res, 404, { error: 'sheet_not_found' });
      if (sheet.originalDeleted) return sendJson(res, 404, { error: 'original_deleted' });
      return sendSheetFile(req, res, sheet);
    }

    // Blatt lesen lassen: nach einem Fehler («Try again») oder wenn es vor der KI hochgeladen wurde
    match = SHEET_READ_PATH.exec(url.pathname);
    if (match) {
      if (req.method !== 'POST') return methodNotAllowed(res, 'POST');
      await readJsonBody(req);
      const user = await currentUser(app, req, res);
      if (!user) return sendJson(res, 401, { error: 'not_signed_in' });
      const sheet = user.isGuest ? null : getSheet(app.db, app.uploadsDir, user.id, match[1]);
      if (!sheet) return sendJson(res, 404, { error: 'sheet_not_found' });
      if (!aiUsable(app.aiSettings)) return sendJson(res, 409, { error: 'reading_unavailable' });
      if (!requeueSheet(app.db, { sheetId: sheet.id, userId: user.id })) return sendJson(res, 409, { error: 'not_retryable' });
      app.jobs.kick();
      return sendJson(res, 202, { ok: true });
    }

    match = SHEET_PATH.exec(url.pathname);
    if (match) {
      if (req.method !== 'DELETE') return methodNotAllowed(res, 'DELETE');
      const user = await currentUser(app, req, res);
      if (!user) return sendJson(res, 401, { error: 'not_signed_in' });
      if (user.isGuest || !deleteSheet(app.db, app.uploadsDir, user.id, match[1])) return sendJson(res, 404, { error: 'sheet_not_found' });
      return sendJson(res, 200, { ok: true });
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
