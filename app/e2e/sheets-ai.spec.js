// Arbeitsblätter lesen, zuordnen und daraus private Fragen schreiben (Schritt 10) im Browser:
// Ein Konto lädt Text (passt / passt zu keinem Handlungsziel), DOCX, PDF mit Text, gescanntes PDF und
// ein Handyfoto hoch; jedes Blatt geht durch die echten Zustände (Lesen, Zuordnen, Schreiben) und
// ist danach bereit, mit den richtigen Zahlen und Zielen. Das Original ist danach gelöscht (kein
// Download, Hinweis in der Zeile; bei Text sofort nach dem Lesen, bei Foto und Scan am Ende); die
// Liste fragt selbst nach und sagt fertige Blätter an. «Couldn't be read» und «Questions couldn't be
// written» mit Grund (leere Datei, kaputtes PDF, Ablehnung der KI), «Try again»; «Read this sheet»
// für Blätter von vor der KI; Pausen mit Grund (Tageslimit, KI-Dienst ausgelastet); Blätter einer
// früheren Modulfassung. Die Fragen kommen mit «from your sheet · <Name>» in die nächsten Runden
// (höchstens 30 %), nur für ihr Konto. Löschen entfernt Liste, Fragen und Zahlen im Dashboard, auch
// mitten in der Verarbeitung. Langsames Netz: Eine alte Antwort ändert die Liste nicht zurück. Ohne
// KI ehrliche Texte und keine Verarbeitung. Startseite mit «Scan your own material» nur mit KI.
// Layout und Zugänglichkeit in Hell und Dunkel.
// Zwei Server: der gewohnte ohne KI (tools/serve-studymate-test.js) und einer mit erfundener KI
// (tools/serve-studymate-ai-test.js, gesteuert über e2e/ai-control.js). Die echte Claude API wird nie
// aufgerufen. Alle Dateien entstehen im Test (keine echten Arbeitsblätter, keine Inhalte des
// Modulbaukastens); jeder Test bekommt ein frisches Modul.
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { expect, test } from '@playwright/test';
import { STUDYMATE_AI_TEST_URL, STUDYMATE_TEST_URL } from '../playwright.config.js';
import {
  AI_DB_FILE, AI_E2E_DIR, AI_OUTBOX, TWO_VERSION_MODULE, aiOff, aiOn, claimModule, failSheetOnce, holdReading, holdSheet, releaseAll,
  releaseReading, releaseSheet, sheetCalls,
} from './ai-control.js';
import {
  axeViolations, collectPageErrors, overlappingElements, screenshotPath, settle, smallTapTargets, tabThrough,
  unlabeledFields, widthsFor, widthsWithOverflow,
} from './layout-checks.js';
import { lastSignInLink } from './outbox.js';
import { cameraJpeg, docxBytes, pdfBytes } from './sheet-files.js';

const AI_URL = STUDYMATE_AI_TEST_URL;
/** Datenbank des Test-Servers ohne KI (tools/serve-studymate-test.js) */
const DB_FILE = path.resolve(import.meta.dirname, '..', 'test-results', 'e2e', 'studymate.db');
/** Ablage der Blätter auf dem Server mit KI (neben seiner Datenbank) */
const AI_UPLOADS = path.join(AI_E2E_DIR, 'uploads');
const AI_NOTE = 'Your worksheet stays private. Its content (text and images) is sent to the Claude API (Anthropic) to write '
  + "questions. StudyMate deletes the original file once it's done with it; the text and the questions stay until you delete the sheet.";
const NO_AI_NOTE = "StudyMate saves your sheets, but it can't read them on this server yet. So for now, no questions are written from them.";
const NOT_SET_UP = "Received – reading sheets isn't set up on this server.";
const UNREAD = 'Received – not read yet.';
const QUOTA_WAIT = "Waiting – you've reached the limit of 10 sheets a day. StudyMate continues tomorrow.";
const BUSY_WAIT = 'Waiting – the AI service is busy. StudyMate tries again in a few minutes.';
const WAITING = 'Waiting to be read…';
const READING = 'Reading your sheet…';
const MATCHING = 'Matching it to the learning objectives…';
const WRITING = 'Writing questions…';
const ORIGINAL_DELETED = '· original file deleted after reading';
const CONFIRM_TAIL = 'The file, its text and the questions from it are removed from StudyMate.';
/** Gründe, wenn das Lesen (lokal) scheitert */
const READ_REASON = {
  empty: 'The file has no text StudyMate could read.',
  unreadable: "StudyMate couldn't read this file.",
};
/** Gründe, wenn Zuordnen oder Schreiben (KI) scheitert */
const WRITE_REASON = {
  refusal: 'The AI declined to write questions from this sheet.',
  rejected: "The AI service didn't accept the request.",
};
/** Richtige Option einer Frage der erfundenen KI (Übungen und Blätter) */
const RIGHT = /Richtige (KI|Blatt)-Antwort/;
/** Ein Takt der Abfrage (2 s) und etwas Luft */
const ONE_POLL_MS = 2_500;

/** @typedef {import('@playwright/test').Page} Page */
/** @typedef {import('@playwright/test').APIRequestContext} APIRequestContext */
/**
 * @typedef {{ id: string, name: string, kind: string, size: number, status: string, version: number, createdAt: string,
 *   error: string | null, matchedObjectives: number[] | null, questionCount: number | null, originalDeleted: boolean }} SheetInfo
 */

test.afterEach(() => {
  // Festgehaltene Aufrufe und den Notschalter nie liegen lassen, auch wenn ein Test scheitert
  releaseAll();
  aiOn();
});

// ---------- Texte ----------

/**
 * Text eines Blatts, das die genannten Handlungsziele behandelt (die erfundene KI ordnet danach zu).
 * @param {string} first erste Zeile des Blatts
 * @param {number[]} objectives
 */
const sheetText = (first, objectives) => `${first}\n${objectives.map((n) => `Handlungsziel ${n}: Inhalte zum Üben.`).join('\n')}\n`;

/** @param {string} module */
const noMatch = (module) => `Ready – this sheet doesn't match any learning objective of M${module}, so no questions were written.`;

/** @param {keyof typeof READ_REASON} code */
const readFailed = (code) => `Couldn't be read. ${READ_REASON[code]}`;

/** @param {keyof typeof WRITE_REASON} code */
const writeFailed = (code) => `Questions couldn't be written. ${WRITE_REASON[code]}`;

// ---------- Anmelden ----------

/**
 * Eindeutige Schuladresse für diesen Lauf (höchstens 3 Links pro Adresse).
 * @param {import('@playwright/test').TestInfo} testInfo
 * @param {string} first
 */
function schoolEmail(testInfo, first) {
  return `${first}.scan${testInfo.project.name}${testInfo.repeatEachIndex}${testInfo.retry}${Date.now().toString(36)}@stu.gbchur.ch`;
}

/** @param {string} base */
const jsonHeaders = (base) => ({ Origin: base, 'Content-Type': 'application/json' });

/**
 * Meldet einen Browser-Kontext an (Link anfordern und einlösen wie die Bestätigungsseite).
 * @param {APIRequestContext} request
 * @param {string} email
 * @param {string} [base]
 */
async function signInAs(request, email, base = AI_URL) {
  const sent = await request.post(`${base}/api/auth/sign-in/magic-link`, { headers: jsonHeaders(base), data: JSON.stringify({ email }) });
  expect(sent.status(), 'Link angefordert').toBe(200);
  const link = lastSignInLink(email, base === AI_URL ? AI_OUTBOX : undefined);
  const token = new URLSearchParams(new URL(link ?? base).hash.slice(1)).get('token') ?? '';
  const params = new URLSearchParams({ token, callbackURL: '/login/confirm?signed-in=1', errorCallbackURL: '/login/confirm' });
  const verified = await request.get(`${base}/api/auth/magic-link/verify?${params}`, {
    headers: { 'X-StudyMate-Confirm': '1' }, maxRedirects: 0,
  });
  expect(verified.status(), 'Link eingelöst').toBe(302);
}

/**
 * Macht den Kontext zum Gast (wie «Continue without signing in»).
 * @param {APIRequestContext} request
 */
async function becomeGuest(request) {
  const res = await request.post(`${AI_URL}/api/auth/sign-in/anonymous`, { headers: jsonHeaders(AI_URL), data: '{}' });
  expect(res.status(), 'Gast angelegt').toBe(200);
}

// ---------- Datenbank, Ablage und API ----------

/**
 * Liest aus der Datenbank eines Test-Servers (nur lesend; der Server schreibt weiter).
 * @template T
 * @param {string} file
 * @param {(db: DatabaseSync) => T} read
 * @returns {T}
 */
function readDb(file, read) {
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    db.exec('PRAGMA busy_timeout = 5000');
    return read(db);
  } finally {
    db.close();
  }
}

/**
 * Ändert die Datenbank des Servers mit KI (nur für Zustände, die sonst einen Neustart brauchten).
 * @param {(db: DatabaseSync) => void} change
 */
function writeDb(change) {
  const db = new DatabaseSync(AI_DB_FILE);
  try {
    db.exec('PRAGMA busy_timeout = 5000');
    change(db);
  } finally {
    db.close();
  }
}

/**
 * Aktive Fragen aus Blättern einer Person, pro Handlungsziel, z. B. { 1: 4, 3: 4 }
 * @param {string} email
 * @param {string} module
 * @returns {Record<string, number>}
 */
const ownQuestions = (email, module) => readDb(AI_DB_FILE, (db) => Object.fromEntries(db.prepare(`
  SELECT q.objective_number AS objective, count(*) AS n FROM question q JOIN "user" u ON u.id = q.owner_user_id
  WHERE u.email = ? AND q.module_number = ? AND q.retired_at IS NULL GROUP BY q.objective_number ORDER BY q.objective_number
`).all(email.toLowerCase(), module).map((row) => [String(row.objective), Number(row.n)])));

/**
 * Fragen eines Blatts (auch zurückgezogene), mit Besitzerin und Quelle
 * @param {string} sheetId
 */
const questionsOfSheet = (sheetId) => readDb(AI_DB_FILE, (db) => db.prepare(`
  SELECT id, objective_number AS objective, source, owner_user_id AS owner, retired_at AS retired, prompt FROM question WHERE sheet_id = ?
  ORDER BY id
`).all(sheetId).map((row) => ({ ...row })));

/**
 * Fragen nach ID (auch nach dem Löschen des Blatts)
 * @param {number[]} ids
 */
const questionsById = (ids) => readDb(AI_DB_FILE, (db) => db.prepare(`
  SELECT id, prompt, options, explanation, hint, retired_at AS retired, sheet_id AS sheet FROM question
  WHERE id IN (SELECT value FROM json_each(?)) ORDER BY id
`).all(JSON.stringify(ids)).map((row) => ({ ...row })));

/**
 * Gelesener Text eines Blatts, oder null
 * @param {string} sheetId
 */
const storedText = (sheetId) => readDb(AI_DB_FILE, (db) => {
  const row = db.prepare('SELECT text FROM sheet_text WHERE sheet_id = ?').get(sheetId);
  return row ? String(row.text) : null;
});

/**
 * Zeile eines Blatts, oder null
 * @param {string} sheetId
 */
const sheetRow = (sheetId) => readDb(AI_DB_FILE, (db) => {
  const row = db.prepare('SELECT status, error, page_count, original_deleted FROM sheet WHERE id = ?').get(sheetId);
  return row ? { ...row } : null;
});

/**
 * Jobs eines Blatts
 * @param {string} sheetId
 */
const jobsOfSheet = (sheetId) => readDb(AI_DB_FILE, (db) => db.prepare(`
  SELECT status, error FROM job WHERE kind = 'sheet' AND target_key = ? ORDER BY id
`).all(`sheet:${sheetId}`).map((row) => ({ ...row })));

/**
 * Offene Runde einer Person in einem Modul laut API, oder null
 * @param {APIRequestContext} request
 * @param {string} module
 */
async function openRound(request, module) {
  const res = await request.get(`${AI_URL}/api/practice/rounds?module=${module}`);
  expect(res.status()).toBe(200);
  return (await res.json()).round;
}

/**
 * Liegt die Datei des Blatts noch in der Ablage?
 * @param {string} sheetId
 */
const fileStored = (sheetId) => fs.existsSync(AI_UPLOADS)
  && fs.readdirSync(AI_UPLOADS, { recursive: true }).some((entry) => path.basename(String(entry)) === sheetId);

/**
 * Lädt ein Blatt direkt über die API hoch (Vorbereitung; der Browser-Weg wird eigens geprüft).
 * @param {APIRequestContext} request
 * @param {string} module
 * @param {string} name
 * @param {Buffer} buffer
 * @param {string} [base]
 * @returns {Promise<SheetInfo>}
 */
async function uploadViaApi(request, module, name, buffer, base = AI_URL) {
  const res = await request.post(`${base}/api/sheets?module=${module}`, {
    headers: { Origin: base, 'Content-Type': 'application/octet-stream', 'X-Sheet-Name': encodeURIComponent(name) },
    data: buffer,
  });
  expect(res.status(), `${name} über die API hochgeladen`).toBe(201);
  return (await res.json()).sheet;
}

/**
 * Liste der Blätter laut Server
 * @param {APIRequestContext} request
 * @param {string} module
 * @param {string} [base]
 * @returns {Promise<{ sheets: SheetInfo[], reading: boolean }>}
 */
async function listViaApi(request, module, base = AI_URL) {
  const res = await request.get(`${base}/api/sheets?module=${module}`);
  expect(res.status(), 'Liste geladen').toBe(200);
  return res.json();
}

/**
 * Wartet, bis ein Blatt laut Server den Zustand hat.
 * @param {APIRequestContext} request
 * @param {string} module
 * @param {string} id
 * @param {string} status
 */
async function waitForStatus(request, module, id, status) {
  await expect.poll(async () => (await listViaApi(request, module)).sheets.find((sheet) => sheet.id === id)?.status, {
    message: `Blatt ${id} im Zustand ${status}`, timeout: 20_000,
  }).toBe(status);
}

/**
 * Lässt die KI die Übungen eines Moduls schreiben und wartet, bis alle 24 da sind.
 * @param {APIRequestContext} request
 * @param {string} module
 */
async function writeExercises(request, module) {
  const res = await request.post(`${AI_URL}/api/modules/${module}/exercises`, { headers: jsonHeaders(AI_URL), data: '{}' });
  expect(res.status(), 'Schreiben gestartet').toBe(202);
  await expect.poll(async () => (await (await request.get(`${AI_URL}/api/modules/${module}`)).json()).exercises.state, { timeout: 15_000 })
    .toBe('done');
}

/**
 * Fragen pro Handlungsziel laut Dashboard-API (mit der Session des Kontexts)
 * @param {APIRequestContext} request
 * @param {string} module
 */
async function practiceCounts(request, module) {
  const res = await request.get(`${AI_URL}/api/modules/${module}`);
  expect(res.status()).toBe(200);
  return (await res.json()).practice;
}

/**
 * Spielt eine ganze Runde über die API (immer richtig) und meldet Herkunft und Blatt jeder Frage.
 * @param {APIRequestContext} request
 * @param {string} module
 * @param {number | null} [objective]
 * @returns {Promise<Array<{ origin: string, sheetName: string | null, prompt: string }>>}
 */
async function playRoundViaApi(request, module, objective = null) {
  const started = await request.post(`${AI_URL}/api/practice/rounds`, {
    headers: jsonHeaders(AI_URL), data: JSON.stringify(objective === null ? { module } : { module, objective }),
  });
  expect([200, 201], 'Runde gestartet').toContain(started.status());
  let { round } = await started.json();
  /** @type {Array<{ origin: string, sheetName: string | null, prompt: string }>} */
  const seen = [];
  while (round?.current) {
    const question = round.current;
    seen.push({ origin: question.origin, sheetName: question.sheetName ?? null, prompt: question.prompt });
    const choice = question.options.findIndex((/** @type {string} */ option) => option.startsWith('Richtige'));
    const res = await request.post(`${AI_URL}/api/practice/rounds/${round.id}/answers`, {
      headers: jsonHeaders(AI_URL), data: JSON.stringify({ position: question.position, choice, clientId: randomUUID() }),
    });
    expect(res.status(), 'Antwort gespeichert').toBe(200);
    ({ round } = await res.json());
  }
  return seen;
}

// ---------- Seite ----------

/** @param {Page} page */
const fileInput = (page) => page.getByRole('main').locator('input[type="file"]');
/** @param {Page} page */
const listHeading = (page) => page.getByRole('main').getByRole('heading', { level: 2, name: /^Your sheets/ });
/** @param {Page} page */
const statusRegion = (page) => page.getByRole('main').getByRole('status');
/** @param {Page} page */
const alertRegion = (page) => page.getByRole('main').getByRole('alert');
/** @param {Page} page */
const counter = (page) => page.locator('.practice-counter');

/**
 * Eintrag eines Blatts in der Liste
 * @param {Page} page
 * @param {string} name
 */
const sheetItem = (page, name) => page.getByRole('main').getByRole('listitem')
  .filter({ has: page.locator('.sheet-name').getByText(name, { exact: true }) });

/**
 * Stand eines Blatts in der Liste
 * @param {Page} page
 * @param {string} name
 */
const stateOf = (page, name) => sheetItem(page, name).locator('.sheet-state');

/**
 * Wählt eine Datei und wartet auf «… is uploaded. StudyMate is reading it now.»
 * @param {Page} page
 * @param {{ name: string, mimeType: string, buffer: Buffer }} file
 * @param {string} [storedName] Fotos kommen als .jpg an
 */
async function chooseAndUpload(page, file, storedName = file.name) {
  await fileInput(page).setInputFiles(file);
  await expect(statusRegion(page)).toHaveText(`${storedName} is uploaded. StudyMate is reading it now.`, { timeout: 30_000 });
  await expect(alertRegion(page)).toHaveText('');
}

/**
 * Zeichnet jeden Stand jedes Blatts in der Liste auf (gleiche Stände direkt hintereinander zählen
 * einmal). Vor dem ersten page.goto aufrufen.
 * @param {Page} page
 */
async function recordStates(page) {
  await page.addInitScript(() => {
    /** @type {Array<{ name: string, state: string }>} */
    const log = [];
    Object.defineProperty(window, '__sheetStates', { value: log });
    new MutationObserver(() => {
      for (const item of document.querySelectorAll('.sheet')) {
        const name = item.querySelector('.sheet-name')?.textContent?.trim() ?? '';
        const state = item.querySelector('.sheet-state')?.textContent?.trim() ?? '';
        const last = log.findLast((entry) => entry.name === name);
        if (!last || last.state !== state) log.push({ name, state });
      }
    }).observe(document, { subtree: true, childList: true, characterData: true });
  });
}

/**
 * Aufgezeichnete Stände eines Blatts
 * @param {Page} page
 * @param {string} name
 * @returns {Promise<string[]>}
 */
const recordedStates = (page, name) => page.evaluate((wanted) => /** @type {any} */ (window).__sheetStates
  .filter((/** @type {{ name: string }} */ entry) => entry.name === wanted).map((/** @type {{ state: string }} */ entry) => entry.state), name);

/**
 * Zählt die Abfragen der Liste (GET /api/sheets)
 * @param {Page} page
 */
function countPolls(page) {
  const polls = { n: 0 };
  page.on('request', (request) => {
    if (request.method() === 'GET' && new URL(request.url()).pathname === '/api/sheets') polls.n++;
  });
  return polls;
}

/**
 * Chips der gezeigten Frage und ihr Text
 * @param {Page} page
 */
async function shownQuestion(page) {
  const chips = (await page.locator('.question-tags .chip').allTextContents()).map((text) => text.trim().replace(/\s+/g, ' '));
  const prompt = (await page.locator('.question-title [lang="de"]').textContent()) ?? '';
  return { chips, prompt };
}

/**
 * Beantwortet die gezeigte Frage richtig (Maus) und wartet auf die Auswertung.
 * @param {Page} page
 */
async function answerRight(page) {
  await page.getByRole('button', { name: RIGHT }).click();
  await page.getByRole('button', { name: 'Check answer' }).click();
  await expect(page.locator('.feedback-title')).toHaveText('Correct.');
}

/**
 * Spielt die laufende Runde im Browser zu Ende (immer richtig) und meldet jede gezeigte Frage.
 * @param {Page} page
 * @param {number} [first] Nummer der gezeigten Frage (eine offene Runde geht mittendrin weiter)
 */
async function playRoundInBrowser(page, first = 1) {
  /** @type {Array<{ chips: string[], prompt: string, description: string }>} */
  const seen = [];
  for (;;) {
    await expect(counter(page)).toHaveText(new RegExp(`^Question ${first + seen.length} of \\d+$`));
    const description = (await page.locator('.question-title').getAttribute('aria-describedby')) === 'question-tags'
      ? ((await page.locator('#question-tags').textContent()) ?? '').trim().replace(/\s+/g, ' ')
      : '';
    seen.push({ ...(await shownQuestion(page)), description });
    await answerRight(page);
    const next = page.getByRole('button', { name: /^(Next question|See results)$/ });
    const label = await next.textContent();
    await next.click();
    if (label === 'See results') break;
  }
  await expect(page.getByRole('region', { name: 'Round complete' })).toBeVisible();
  return seen;
}

/**
 * Abstand zwischen «·» und dem Dateinamen im Chip «from your sheet · …» (in Pixeln), oder null
 * @param {Page} page
 */
const chipGap = (page) => page.evaluate(() => {
  const bdi = document.querySelector('.question-tags .chip bdi');
  const text = bdi?.previousSibling;
  if (!bdi || !text || text.nodeType !== Node.TEXT_NODE) return null;
  const dot = (text.textContent ?? '').lastIndexOf('·');
  if (dot < 0) return null;
  const range = document.createRange();
  range.setStart(text, dot);
  range.setEnd(text, dot + 1);
  const dotBox = range.getBoundingClientRect();
  const nameBox = bdi.getClientRects()[0] ?? bdi.getBoundingClientRect();
  // Der Name beginnt auf einer neuen Zeile (langer Name auf dem Handy): Der Umbruch trennt beides
  if (nameBox.top >= dotBox.bottom - 1) return Number.POSITIVE_INFINITY;
  return nameBox.left - dotBox.right;
});

// ---------- Mit KI: hochladen, lesen, zuordnen, Fragen schreiben ----------

test('Mit KI: TXT (passt / passt nicht), DOCX, PDF mit Text, Scan und Foto gehen durch die echten Zustände, die Liste fragt selbst nach, das Original ist danach weg', async ({ page }, testInfo) => {
  test.setTimeout(150_000);
  const errors = collectPageErrors(page);
  const module = claimModule();
  const email = schoolEmail(testInfo, 'lea');
  await signInAs(page.request, email);
  await recordStates(page);
  const polls = countPolls(page);
  await page.goto(`${AI_URL}/module/${module}/files`);
  const main = page.getByRole('main');
  await expect(listHeading(page)).toHaveText('Your sheets (0)');
  await expect(main.locator('.sheets-note')).toHaveText(AI_NOTE);
  await expect(fileInput(page)).toHaveAccessibleDescription(new RegExp(`${AI_NOTE.slice(0, 40)}.*until you delete the sheet\\.$`));
  expect((await listViaApi(page.request, module)).reading, 'Server liest Blätter').toBe(true);
  // Kein Neuladen der Seite bis zum Schluss: Die Liste aktualisiert sich selbst
  await page.evaluate(() => Object.defineProperty(window, '__samePage', { value: true }));

  // 1. Text, der zu Ziel 1 und 3 passt, Schritt für Schritt festgehalten
  const dnsName = 'DNS-Grundlagen.txt';
  holdReading();
  await chooseAndUpload(page, { name: dnsName, mimeType: 'text/plain', buffer: Buffer.from(sheetText('DNS-Grundlagen', [1, 3])) });
  await expect(stateOf(page, dnsName)).toHaveText(WAITING);
  await expect(stateOf(page, dnsName)).toHaveText(READING, { timeout: 10_000 });
  const [dns] = (await listViaApi(page.request, module)).sheets;
  expect(sheetRow(dns.id)).toMatchObject({ status: 'reading', original_deleted: 0 });
  expect(storedText(dns.id), 'noch nichts gelesen').toBeNull();

  holdSheet(module, 'match');
  releaseReading();
  await expect(stateOf(page, dnsName)).toHaveText(MATCHING, { timeout: 10_000 });
  expect(storedText(dns.id), 'gelesener Text gespeichert').toBe(sheetText('DNS-Grundlagen', [1, 3]).trim());
  // Text gespeichert: Das Original ist schon jetzt gelöscht, die Zeile sagt es und bietet keinen Download mehr
  expect(fileStored(dns.id), 'Original nach dem Lesen gelöscht').toBe(false);
  expect(sheetRow(dns.id)).toMatchObject({ status: 'matching', original_deleted: 1 });
  await expect(sheetItem(page, dnsName).locator('.sheet-meta')).toHaveText(new RegExp(` ${ORIGINAL_DELETED}$`));
  await expect(sheetItem(page, dnsName).getByRole('link')).toHaveCount(0);
  await expect(sheetItem(page, dnsName).getByRole('button', { name: /^(Try again|Read this sheet)/ })).toHaveCount(0);

  holdSheet(module, 'write');
  releaseSheet(module, 'match');
  await expect(stateOf(page, dnsName)).toHaveText(WRITING, { timeout: 10_000 });

  releaseSheet(module, 'write');
  const dnsReady = 'Ready – 8 questions for learning objectives 1 and 3. They come up in your next rounds.';
  await expect(stateOf(page, dnsName)).toHaveText(dnsReady, { timeout: 10_000 });
  await expect(statusRegion(page)).toHaveText(`${dnsName}: ${dnsReady}`);
  expect(await recordedStates(page, dnsName), 'alle Zustände der Reihe nach').toEqual([WAITING, READING, MATCHING, WRITING, dnsReady]);

  // Original gelöscht: Hinweis, kein Download (auch nicht über die API), Datei weg; Text und Fragen bleiben
  const dnsItem = sheetItem(page, dnsName);
  await expect(dnsItem.locator('.sheet-meta')).toHaveText(new RegExp(` ${ORIGINAL_DELETED}$`));
  await expect(dnsItem.getByRole('link')).toHaveCount(0);
  await expect(dnsItem.getByRole('button', { name: `Delete ${dnsName}`, exact: true })).toBeVisible();
  const download = await page.request.get(`${AI_URL}/api/sheets/${dns.id}/file`);
  expect(download.status(), 'Download nach dem Lesen').toBe(404);
  expect(await download.json()).toEqual({ error: 'original_deleted' });
  expect(fileStored(dns.id), 'Original in der Ablage gelöscht').toBe(false);
  expect(sheetRow(dns.id)).toMatchObject({ status: 'ready', error: null, original_deleted: 1 });
  expect(storedText(dns.id)).toContain('DNS-Grundlagen');
  expect(ownQuestions(email, module)).toEqual({ 1: 4, 3: 4 });
  expect(questionsOfSheet(dns.id).every((question) => question.source === 'sheet' && question.owner !== null)).toBe(true);

  // 2. Weitere Blätter ohne Festhalten, eins nach dem anderen hochgeladen; die Liste holt alles selbst nach
  const photo = await cameraJpeg(page, 1600, 1200);
  const uploads = [
    { file: { name: 'Ferienplanung.txt', mimeType: 'text/plain', buffer: Buffer.from('Ferienplanung Sommerlager\nDieses Blatt gehört zu keinem Handlungsziel des Moduls.\n') },
      stored: 'Ferienplanung.txt', ready: noMatch(module) },
    { file: { name: 'Übung Webserver.docx', mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', buffer: docxBytes('Übung Webserver: Handlungsziel 2 – virtuelle Hosts einrichten') },
      stored: 'Übung Webserver.docx', ready: 'Ready – 4 questions for learning objective 2. They come up in your next rounds.' },
    // Text-PDF nennt auch ein Ziel, das es im Modul nicht gibt (7): Der Server lässt es weg
    { file: { name: 'Mailserver.pdf', mimeType: 'application/pdf', buffer: pdfBytes('Mailserver: Handlungsziel 1 und Handlungsziel 7') },
      stored: 'Mailserver.pdf', ready: 'Ready – 4 questions for learning objective 1. They come up in your next rounds.' },
    // Kaum Text: gilt als Scan und geht als PDF an die KI (die erfundene KI ordnet Ziel 3 zu)
    { file: { name: 'Scan Tafel.pdf', mimeType: 'application/pdf', buffer: pdfBytes('Scan') },
      stored: 'Scan Tafel.pdf', ready: 'Ready – 4 questions for learning objective 3. They come up in your next rounds.' },
    // Foto: geht als Bild an die KI (die erfundene KI ordnet Ziel 2 zu)
    { file: { name: 'IMG_3001.jpeg', mimeType: 'image/jpeg', buffer: photo },
      stored: 'IMG_3001.jpg', ready: 'Ready – 4 questions for learning objective 2. They come up in your next rounds.' },
  ];
  for (const [i, upload] of uploads.entries()) {
    await chooseAndUpload(page, upload.file, upload.stored);
    await expect(listHeading(page)).toHaveText(`Your sheets (${i + 2})`);
  }
  for (const upload of uploads) {
    await expect(stateOf(page, upload.stored), `${upload.stored}: fertig`).toHaveText(upload.ready, { timeout: 20_000 });
    const states = await recordedStates(page, upload.stored);
    expect(states[0], `${upload.stored}: zuerst wartend`).toBe(WAITING);
    expect(states.at(-1)).toBe(upload.ready);
    expect(states.slice(1, -1).every((state) => [READING, MATCHING, WRITING].includes(state)), `${upload.stored}: Zwischenstände ${states}`).toBe(true);
    const item = sheetItem(page, upload.stored);
    await expect(item.locator('.sheet-meta')).toHaveText(new RegExp(` ${ORIGINAL_DELETED}$`));
    await expect(item.getByRole('link')).toHaveCount(0);
  }
  await expect(main.locator('.sheet-name')).toHaveText([...uploads.map((upload) => upload.stored).reverse(), dnsName]);

  // Was die KI bekam: Text aus TXT, DOCX und Text-PDF; der Scan als PDF, das Foto als JPEG-Bild.
  // Ohne passendes Ziel kein zweiter Aufruf.
  const calls = sheetCalls(module).map((call) => `${call.step} ${call.block} ${call.mediaType ?? '-'} ${call.realFile} «${call.title}» ${call.outcome}`);
  expect(calls.sort()).toEqual([
    'match document application/pdf true «PDF-Scan» ok',
    'match image image/jpeg true «Foto» ok',
    'match text - false «DNS-Grundlagen» ok',
    'match text - false «Ferienplanung Sommerlager» ok',
    'match text - false «Mailserver: Handlungsziel 1 und Handlungsziel 7» ok',
    'match text - false «Übung Webserver: Handlungsziel 2 – virtuelle Hosts einrichten» ok',
    'write document application/pdf true «PDF-Scan» ok',
    'write image image/jpeg true «Foto» ok',
    'write text - false «DNS-Grundlagen» ok',
    'write text - false «Mailserver: Handlungsziel 1 und Handlungsziel 7» ok',
    'write text - false «Übung Webserver: Handlungsziel 2 – virtuelle Hosts einrichten» ok',
  ]);

  // Server und Datenbank stimmen mit der Liste überein
  const { sheets } = await listViaApi(page.request, module);
  const byName = Object.fromEntries(sheets.map((sheet) => [sheet.name, sheet]));
  expect(byName['Ferienplanung.txt']).toMatchObject({ status: 'ready', matchedObjectives: [], questionCount: 0, originalDeleted: true });
  expect(byName['Mailserver.pdf']).toMatchObject({ status: 'ready', matchedObjectives: [1], questionCount: 4, originalDeleted: true });
  expect(byName['Scan Tafel.pdf']).toMatchObject({ status: 'ready', matchedObjectives: [3], questionCount: 4 });
  expect(byName['IMG_3001.jpg']).toMatchObject({ status: 'ready', matchedObjectives: [2], questionCount: 4 });
  expect(sheetRow(byName['Scan Tafel.pdf'].id)?.page_count, 'Seiten des Scans').toBe(1);
  expect(sheets.every((sheet) => !fileStored(sheet.id)), 'kein Original mehr in der Ablage').toBe(true);
  expect(storedText(byName['Mailserver.pdf'].id)).toBe('Mailserver: Handlungsziel 1 und Handlungsziel 7');
  expect(storedText(byName['IMG_3001.jpg'].id), 'Foto: kein lokal gelesener Text').toBeNull();
  expect(ownQuestions(email, module)).toEqual({ 1: 8, 2: 8, 3: 8 });

  // Alles fertig: Die Liste fragt nicht mehr nach; die Seite wurde nie neu geladen
  const before = polls.n;
  await page.waitForTimeout(ONE_POLL_MS);
  expect(polls.n - before, 'Abfragen, wenn nichts mehr läuft').toBe(0);
  expect(await page.evaluate(() => /** @type {any} */ (window).__samePage)).toBe(true);

  // Neu laden: dieselben Stände
  await page.reload();
  await expect(listHeading(page)).toHaveText('Your sheets (6)');
  await expect(stateOf(page, dnsName)).toHaveText(dnsReady);
  for (const upload of uploads) await expect(stateOf(page, upload.stored)).toHaveText(upload.ready);
  expect(errors, 'Konsolenfehler').toEqual([]);
});

test('Gescheitert mit Grund: leere Textdatei und kaputtes PDF («Couldn\'t be read»), Ablehnung der KI beim Zuordnen und Schreiben, abgewiesene Anfrage («Questions couldn\'t be written»); «Try again»', async ({ page }, testInfo) => {
  test.setTimeout(120_000);
  const errors = collectPageErrors(page);
  const module = claimModule();
  const email = schoolEmail(testInfo, 'max');
  await signInAs(page.request, email);
  await recordStates(page);
  const polls = countPolls(page);
  await page.goto(`${AI_URL}/module/${module}/files`);
  await expect(listHeading(page)).toHaveText('Your sheets (0)');

  // kept: Das Lesen scheiterte, das Original bleibt (Download); sonst ist der Text gespeichert und das Original weg
  const cases = [
    { name: 'Leer.txt', buffer: Buffer.from('   \n\t\n   \n'), mimeType: 'text/plain', text: readFailed('empty'), error: 'empty', kept: true },
    { name: 'Kaputt.pdf', buffer: Buffer.from('%PDF-1.7\nDas ist kein PDF, nur ein Anfang.\n%%EOF\n'), mimeType: 'application/pdf', text: readFailed('unreadable'), error: 'unreadable', kept: true },
    { name: 'Abgelehnt beim Zuordnen.txt', buffer: Buffer.from(sheetText('Zuordnen', [1])), mimeType: 'text/plain', text: writeFailed('refusal'), error: 'refusal', kept: false, fail: /** @type {const} */ (['match', 'refusal']) },
    { name: 'Abgelehnt beim Schreiben.txt', buffer: Buffer.from(sheetText('Schreiben', [2])), mimeType: 'text/plain', text: writeFailed('refusal'), error: 'refusal', kept: false, fail: /** @type {const} */ (['write', 'refusal']) },
    { name: 'Abgewiesen.txt', buffer: Buffer.from(sheetText('Abgewiesen', [3])), mimeType: 'text/plain', text: writeFailed('rejected'), error: 'rejected', kept: false, fail: /** @type {const} */ (['match', 'rejected']) },
  ];
  for (const [i, sheet] of cases.entries()) {
    if (sheet.fail) failSheetOnce(module, sheet.fail[0], sheet.fail[1]);
    await chooseAndUpload(page, { name: sheet.name, mimeType: sheet.mimeType, buffer: sheet.buffer });
    await expect(listHeading(page)).toHaveText(`Your sheets (${i + 1})`);
    // Fertig abwarten: Die Steuerdatei für den nächsten Fehler gilt sonst womöglich dem falschen Blatt
    await expect(stateOf(page, sheet.name), sheet.name).toHaveText(sheet.text, { timeout: 20_000 });
    await expect(statusRegion(page)).toHaveText(`${sheet.name}: ${sheet.text}`);
  }

  const { sheets } = await listViaApi(page.request, module);
  for (const sheet of cases) {
    const info = sheets.find((entry) => entry.name === sheet.name);
    expect(info, sheet.name).toMatchObject({ status: 'failed', error: sheet.error, questionCount: null, originalDeleted: !sheet.kept });
    const item = sheetItem(page, sheet.name);
    await expect(item.getByRole('button', { name: `Try again ${sheet.name}`, exact: true })).toBeVisible();
    if (sheet.kept) {
      await expect(item.locator('.sheet-meta')).not.toContainText('original file deleted');
      await expect(item.getByRole('link', { name: `Download ${sheet.name}`, exact: true })).toBeVisible();
    } else {
      await expect(item.locator('.sheet-meta')).toHaveText(new RegExp(` ${ORIGINAL_DELETED}$`));
      await expect(item.getByRole('link')).toHaveCount(0);
    }
    expect(fileStored(String(info?.id)), `${sheet.name}: Original in der Ablage`).toBe(sheet.kept);
    expect(questionsOfSheet(String(info?.id)), `${sheet.name}: keine Fragen`).toEqual([]);
    expect(jobsOfSheet(String(info?.id))).toEqual([{ status: 'failed', error: sheet.error }]);
    const states = await recordedStates(page, sheet.name);
    expect(states[0]).toBe(WAITING);
    expect(states.at(-1)).toBe(sheet.text);
  }
  expect(ownQuestions(email, module), 'keine Fragen aus gescheiterten Blättern').toEqual({});
  // Was bei der KI ankam: leere und kaputte Dateien gar nicht
  expect(sheetCalls(module).map((call) => `${call.step} «${call.title}» ${call.outcome}`)).toEqual([
    'match «Zuordnen» refusal',
    'match «Schreiben» ok',
    'write «Schreiben» refusal',
    'match «Abgewiesen» rejected',
  ]);
  // Nichts läuft mehr: keine Abfragen
  let before = polls.n;
  await page.waitForTimeout(ONE_POLL_MS);
  expect(polls.n - before, 'Abfragen, wenn nichts mehr läuft').toBe(0);

  // «Try again» per Tastatur: Die Zuordnung von vorhin gilt weiter, nur das Schreiben läuft noch einmal
  const retryName = 'Abgelehnt beim Schreiben.txt';
  const retryItem = sheetItem(page, retryName);
  await retryItem.getByRole('button', { name: `Try again ${retryName}`, exact: true }).focus();
  await page.keyboard.press('Enter');
  await expect(statusRegion(page)).toHaveText(`StudyMate is reading ${retryName} now.`);
  // Der Knopf verschwindet, der Fokus bleibt im Eintrag (auf «Delete»)
  await expect(retryItem.getByRole('button', { name: `Delete ${retryName}`, exact: true })).toBeFocused();
  const retryReady = 'Ready – 4 questions for learning objective 2. They come up in your next rounds.';
  await expect(stateOf(page, retryName)).toHaveText(retryReady, { timeout: 20_000 });
  await expect(statusRegion(page)).toHaveText(`${retryName}: ${retryReady}`);
  await expect(retryItem.getByRole('button', { name: /^Try again/ })).toHaveCount(0);
  const retried = sheets.find((entry) => entry.name === retryName);
  expect(jobsOfSheet(String(retried?.id))).toEqual([{ status: 'failed', error: 'refusal' }, { status: 'done', error: null }]);
  expect(ownQuestions(email, module)).toEqual({ 2: 4 });
  expect(sheetCalls(module).slice(4).map((call) => `${call.step} «${call.title}» ${call.outcome}`)).toEqual(['write «Schreiben» ok']);

  // «Try again» bei der leeren Datei: scheitert wieder, mit demselben Grund; das Original bleibt
  const empty = sheetItem(page, 'Leer.txt');
  await empty.getByRole('button', { name: 'Try again Leer.txt', exact: true }).click();
  await expect(statusRegion(page)).toHaveText('StudyMate is reading Leer.txt now.');
  await expect(statusRegion(page)).toHaveText(`Leer.txt: ${readFailed('empty')}`, { timeout: 20_000 });
  await expect(stateOf(page, 'Leer.txt')).toHaveText(readFailed('empty'));
  await expect(empty.getByRole('link', { name: 'Download Leer.txt', exact: true })).toBeVisible();
  before = polls.n;
  await page.waitForTimeout(ONE_POLL_MS);
  expect(polls.n - before, 'Abfragen, wenn nichts mehr läuft').toBe(0);
  expect(errors, 'Konsolenfehler').toEqual([]);
});

test('Vor der KI hochgeladen: «Received – not read yet.» mit «Read this sheet»; danach wird das Blatt gelesen', async ({ page }, testInfo) => {
  test.setTimeout(90_000);
  const errors = collectPageErrors(page);
  const module = claimModule();
  const email = schoolEmail(testInfo, 'ida');
  await signInAs(page.request, email);
  const polls = countPolls(page);
  // Notschalter an: Der Server speichert, liest aber nicht
  aiOff();
  await page.goto(`${AI_URL}/module/${module}/files`);
  await expect(page.getByRole('main').locator('.sheets-note')).toHaveText(NO_AI_NOTE);
  const name = 'Vorher.txt';
  await fileInput(page).setInputFiles({ name, mimeType: 'text/plain', buffer: Buffer.from(sheetText('Vorher', [1])) });
  await expect(statusRegion(page)).toHaveText(`${name} is uploaded.`);
  await expect(stateOf(page, name)).toHaveText(NOT_SET_UP);
  await expect(sheetItem(page, name).getByRole('button', { name: /^Read this sheet/ })).toHaveCount(0);
  const [sheet] = (await listViaApi(page.request, module)).sheets;
  expect(jobsOfSheet(sheet.id), 'kein Job ohne KI').toEqual([]);

  // KI wieder da: Das Blatt wartet, bis die Person es lesen lässt; nichts fragt nach
  aiOn();
  await recordStates(page);
  await page.reload();
  await expect(page.getByRole('main').locator('.sheets-note')).toHaveText(AI_NOTE);
  await expect(stateOf(page, name)).toHaveText(UNREAD);
  const item = sheetItem(page, name);
  const readButton = item.getByRole('button', { name: `Read this sheet ${name}`, exact: true });
  await expect(readButton).toBeVisible();
  await expect(item.getByRole('link', { name: `Download ${name}`, exact: true })).toBeVisible();
  const before = polls.n;
  await page.waitForTimeout(ONE_POLL_MS);
  expect(polls.n - before, 'keine Abfragen ohne Job').toBe(0);
  expect(jobsOfSheet(sheet.id)).toEqual([]);

  // «Read this sheet» per Tastatur
  await readButton.focus();
  await page.keyboard.press('Enter');
  await expect(statusRegion(page)).toHaveText(`StudyMate is reading ${name} now.`);
  await expect(item.getByRole('button', { name: `Delete ${name}`, exact: true })).toBeFocused();
  const ready = 'Ready – 4 questions for learning objective 1. They come up in your next rounds.';
  await expect(stateOf(page, name)).toHaveText(ready, { timeout: 20_000 });
  await expect(statusRegion(page)).toHaveText(`${name}: ${ready}`);
  const states = await recordedStates(page, name);
  expect(states.slice(0, 2)).toEqual([UNREAD, WAITING]);
  expect(states.at(-1)).toBe(ready);
  await expect(item.locator('.sheet-meta')).toHaveText(new RegExp(` ${ORIGINAL_DELETED}$`));
  await expect(item.getByRole('link')).toHaveCount(0);
  await expect(item.getByRole('button', { name: /^Read this sheet/ })).toHaveCount(0);
  expect(jobsOfSheet(sheet.id)).toEqual([{ status: 'done', error: null }]);
  expect(ownQuestions(email, module)).toEqual({ 1: 4 });
  expect(errors, 'Konsolenfehler').toEqual([]);
});

test('Pausen sagen ihren Grund: Tageslimit von 10 Blättern; KI-Dienst ausgelastet, danach geht es von selbst weiter', async ({ page }, testInfo) => {
  test.setTimeout(150_000);
  const errors = collectPageErrors(page);
  const module = claimModule();
  await signInAs(page.request, schoolEmail(testInfo, 'jana'));
  // Zehn Blätter an einem Tag (über die API, alle fertig)
  const ten = [];
  for (let n = 1; n <= 10; n++) ten.push(await uploadViaApi(page.request, module, `Blatt ${n}.txt`, Buffer.from(sheetText(`Blatt ${n}`, [1]))));
  await expect.poll(async () => (await listViaApi(page.request, module)).sheets.filter((sheet) => sheet.status === 'ready').length, { timeout: 60_000 })
    .toBe(10);

  // Das elfte wartet bis morgen und sagt warum; an die KI geht davon nichts
  await page.goto(`${AI_URL}/module/${module}/files`);
  const eleventh = 'Elftes Blatt.txt';
  await chooseAndUpload(page, { name: eleventh, mimeType: 'text/plain', buffer: Buffer.from(sheetText('Elftes Blatt', [2])) });
  await expect(stateOf(page, eleventh)).toHaveText(QUOTA_WAIT, { timeout: 10_000 });
  const waiting = (await listViaApi(page.request, module)).sheets.find((sheet) => sheet.name === eleventh);
  expect(waiting).toMatchObject({ status: 'received', job: { status: 'queued', error: 'quota' } });
  expect(sheetCalls(module).filter((call) => call.title === 'Elftes Blatt')).toEqual([]);
  await expect(sheetItem(page, eleventh).getByRole('button', { name: /^(Try again|Read this sheet)/ })).toHaveCount(0);
  await page.reload();
  await expect(stateOf(page, eleventh)).toHaveText(QUOTA_WAIT);

  // KI-Dienst ausgelastet (Ratenlimit) beim Zuordnen: Die Zeile sagt es; nach der Pause geht es weiter
  const busyModule = claimModule();
  await signInAs(page.request, schoolEmail(testInfo, 'kurt'));
  failSheetOnce(busyModule, 'match', 'rate_limited');
  await page.goto(`${AI_URL}/module/${busyModule}/files`);
  const name = 'Viel los.txt';
  await chooseAndUpload(page, { name, mimeType: 'text/plain', buffer: Buffer.from(sheetText('Viel los', [3])) });
  await expect(stateOf(page, name)).toHaveText(BUSY_WAIT, { timeout: 10_000 });
  const ready = 'Ready – 4 questions for learning objective 3. They come up in your next rounds.';
  await expect(stateOf(page, name)).toHaveText(ready, { timeout: 60_000 });
  await expect(statusRegion(page)).toHaveText(`${name}: ${ready}`);
  expect(sheetCalls(busyModule).map((call) => `${call.step} ${call.outcome}`)).toEqual(['match rate_limited', 'match ok', 'write ok']);
  expect(errors, 'Konsolenfehler').toEqual([]);
});

test('Blatt einer früheren Modulfassung: «Ready – N questions, written for an earlier version …», die Fragen kommen nicht in Runden der aktuellen Fassung', async ({ page }, testInfo) => {
  const errors = collectPageErrors(page);
  const module = TWO_VERSION_MODULE.number;
  const email = schoolEmail(testInfo, 'lisa');
  await signInAs(page.request, email);
  const sheet = await uploadViaApi(page.request, module, 'Alte Fassung.txt', Buffer.from(sheetText('Alte Fassung', [1, 2])));
  await waitForStatus(page.request, module, sheet.id, 'ready');
  expect(ownQuestions(email, module)).toEqual({ 1: 4, 2: 4 });
  // Wie nach dem Import einer neuen Fassung: Blatt und Fragen gehören zur Fassung davor
  writeDb((db) => {
    db.prepare('UPDATE sheet SET module_version = 1 WHERE id = ?').run(sheet.id);
    db.prepare('UPDATE question SET module_version = 1 WHERE sheet_id = ?').run(sheet.id);
  });

  await page.goto(`${AI_URL}/module/${module}/files`);
  await expect(stateOf(page, 'Alte Fassung.txt'))
    .toHaveText(`Ready – 8 questions, written for an earlier version of M${module}, so they don't come up in rounds for the current version.`);
  await expect(sheetItem(page, 'Alte Fassung.txt').locator('.sheet-meta')).toHaveText(new RegExp(` · for an earlier version of M${module} ${ORIGINAL_DELETED}$`));
  // Die aktuelle Fassung hat keine Fragen: keine Runde
  expect((await practiceCounts(page.request, module)).total).toBe(0);
  const started = await page.request.post(`${AI_URL}/api/practice/rounds`, { headers: jsonHeaders(AI_URL), data: JSON.stringify({ module }) });
  expect(await started.json()).toMatchObject({ round: null, reason: 'no_questions' });
  expect(errors, 'Konsolenfehler').toEqual([]);
});

// ---------- Üben ----------

test('Fragen aus dem Blatt kommen in der nächsten Runde mit «from your sheet · Name», höchstens 30 %; ein zweites Konto und Gäste sehen sie nie', async ({ page, browser }, testInfo) => {
  test.setTimeout(150_000);
  const errors = collectPageErrors(page);
  const module = claimModule();
  const email = schoolEmail(testInfo, 'nina');
  await signInAs(page.request, email);
  await writeExercises(page.request, module);
  const names = ['Netzwerk-Grundlagen.txt', 'Routing und Switching.txt'];
  for (const name of names) {
    const sheet = await uploadViaApi(page.request, module, name, Buffer.from(sheetText(name.replace(/\.txt$/, ''), [1, 2, 3])));
    await waitForStatus(page.request, module, sheet.id, 'ready');
  }
  expect(ownQuestions(email, module)).toEqual({ 1: 8, 2: 8, 3: 8 });

  // Runde im Browser: Blatt-Fragen mit Chip und Dateinamen, Modulfragen wie bisher
  await page.goto(`${AI_URL}/module/${module}/practice`);
  await expect(counter(page)).toHaveText('Question 1 of 10');
  const seen = await playRoundInBrowser(page);
  const fromSheets = seen.filter((question) => question.prompt.startsWith('Blatt-Frage'));
  expect(fromSheets.length, 'Blatt-Fragen in der Runde').toBeGreaterThan(0);
  expect(fromSheets.length, 'höchstens 30 % der Runde').toBeLessThanOrEqual(3);
  for (const question of seen) {
    const title = /zu «(.+)» \(Handlungsziel/.exec(question.prompt)?.[1];
    if (title) {
      // Der Chip nennt genau das Blatt, aus dem die Frage stammt; Screenreader hören ihn mit
      expect(question.chips[1], question.prompt).toBe(`from your sheet · ${title}.txt`);
      expect(question.description, 'Beschreibung der Frage').toContain(`from your sheet · ${title}.txt`);
      expect(question.chips.join(' | ')).not.toContain('Written by AI');
    } else {
      expect(question.chips[1], question.prompt).toBe('from the module');
      expect(question.chips).toContain('Written by AI – not reviewed');
    }
  }

  // Weitere Runden über die API: nie mehr als 3 von 10 aus Blättern
  for (let round = 0; round < 3; round++) {
    const items = await playRoundViaApi(page.request, module);
    const sheetItems = items.filter((item) => item.origin === 'sheet');
    expect(items.length, `Runde ${round + 2}: Grösse`).toBe(10);
    expect(sheetItems.length, `Runde ${round + 2}: Blatt-Fragen`).toBeGreaterThan(0);
    expect(sheetItems.length, `Runde ${round + 2}: höchstens 30 %`).toBeLessThanOrEqual(3);
    expect(sheetItems.every((item) => names.includes(String(item.sheetName)))).toBe(true);
  }

  // Dashboard und API zählen die eigenen Fragen mit
  expect(await practiceCounts(page.request, module)).toEqual({ total: 48, byObjective: { 1: 16, 2: 16, 3: 16 } });
  await page.goto(`${AI_URL}/module/${module}`);
  const figures = page.locator('.objective-figures');
  await expect(figures).toHaveCount(3);
  for (const figure of await figures.all()) await expect(figure).toContainText(/ of 16 questions mastered/);

  // Zweites Konto: keine fremden Blätter, keine fremden Fragen, nur die 24 des Moduls
  const other = await browser.newContext();
  const otherPage = await other.newPage();
  const otherErrors = collectPageErrors(otherPage);
  await signInAs(otherPage.request, schoolEmail(testInfo, 'otto'));
  expect((await listViaApi(otherPage.request, module)).sheets).toEqual([]);
  expect(await practiceCounts(otherPage.request, module)).toEqual({ total: 24, byObjective: { 1: 8, 2: 8, 3: 8 } });
  await otherPage.goto(`${AI_URL}/module/${module}`);
  await expect(otherPage.locator('.objective-figures')).toHaveCount(3);
  for (const figure of await otherPage.locator('.objective-figures').all()) await expect(figure).toContainText('0% · 0 of 8 questions mastered');
  await otherPage.goto(`${AI_URL}/module/${module}/practice`);
  const otherSeen = await playRoundInBrowser(otherPage);
  expect(otherSeen.filter((question) => question.chips.some((chip) => chip.startsWith('from your sheet'))), 'zweites Konto: keine Blatt-Fragen').toEqual([]);
  for (let round = 0; round < 2; round++) {
    expect((await playRoundViaApi(otherPage.request, module)).filter((item) => item.origin === 'sheet')).toEqual([]);
  }
  // Auch gezielt pro Handlungsziel nur Fragen des Moduls (gemeisterte fehlen in der Runde)
  const objectiveRound = await playRoundViaApi(otherPage.request, module, 2);
  expect(objectiveRound.length).toBeGreaterThan(0);
  expect(objectiveRound.filter((item) => item.origin !== 'ai')).toEqual([]);
  expect(otherErrors, 'Konsolenfehler (zweites Konto)').toEqual([]);
  await other.close();

  // Gast: ebenso nichts aus fremden Blättern
  const guest = await browser.newContext();
  await becomeGuest(guest.request);
  expect((await playRoundViaApi(guest.request, module)).filter((item) => item.origin === 'sheet')).toEqual([]);
  expect(await practiceCounts(guest.request, module)).toEqual({ total: 24, byObjective: { 1: 8, 2: 8, 3: 8 } });
  await guest.close();
  expect(errors, 'Konsolenfehler').toEqual([]);
});

test('Chip «from your sheet · Name»: sichtbarer Abstand nach dem Punkt, langer Name bleibt in der Karte; Löschen des einzigen Blatts entfernt die offene Runde ohne Antworten', async ({ page }, testInfo) => {
  const errors = collectPageErrors(page);
  const module = claimModule();
  await signInAs(page.request, schoolEmail(testInfo, 'olga'));
  const name = 'Arbeitsblatt_Netzwerkdienste_DNS_und_DHCP_Kapitel_3.txt';
  const sheet = await uploadViaApi(page.request, module, name, Buffer.from(sheetText('Kapitel 3', [1])));
  await waitForStatus(page.request, module, sheet.id, 'ready');
  // Nur Blatt-Fragen im Modul: Die erste Frage stammt sicher aus dem Blatt
  await page.goto(`${AI_URL}/module/${module}/practice`);
  const chip = page.locator('.question-tags .chip').nth(1);
  await expect(chip).toHaveText(`from your sheet · ${name}`);
  const gap = await chipGap(page);
  expect(gap, 'Abstand zwischen «·» und dem Dateinamen (px)').not.toBeNull();
  await page.locator('.question-tags').screenshot({ path: screenshotPath('sheets-ai', `${testInfo.project.name}-chip.png`) });
  expect.soft(Number(gap), 'Abstand zwischen «·» und dem Dateinamen (px)').toBeGreaterThanOrEqual(2);
  // Der Chip bleibt in der Karte, auch bei 320 px
  await page.setViewportSize({ width: 320, height: 700 });
  const fits = await page.evaluate(() => {
    const card = document.querySelector('.question-card')?.getBoundingClientRect();
    const tag = document.querySelectorAll('.question-tags .chip')[1]?.getBoundingClientRect();
    return Boolean(card && tag && tag.right <= card.right + 0.5 && tag.left >= card.left - 0.5);
  });
  expect(fits, 'Chip innerhalb der Karte').toBe(true);

  // Die Runde besteht nur aus Fragen dieses Blatts und hat noch keine Antwort: Löschen entfernt sie
  expect(await openRound(page.request, module)).not.toBeNull();
  const deleted = await page.request.delete(`${AI_URL}/api/sheets/${sheet.id}`, { headers: { Origin: AI_URL } });
  expect(deleted.status()).toBe(200);
  expect(await openRound(page.request, module), 'offene Runde nach dem Löschen').toBeNull();
  await page.reload();
  await expect(page.getByText('There are no questions for this module yet.')).toBeVisible();
  expect(errors, 'Konsolenfehler').toEqual([]);
});

// ---------- Löschen ----------

test('Löschen entfernt alles: Liste, Fragen in der offenen und der nächsten Runde, Zahlen im Dashboard; Text und Inhalt der Fragen sind weg', async ({ page }, testInfo) => {
  test.setTimeout(150_000);
  const errors = collectPageErrors(page);
  const module = claimModule();
  const email = schoolEmail(testInfo, 'paul');
  await signInAs(page.request, email);
  await writeExercises(page.request, module);
  const name = 'Löschen.txt';
  const sheet = await uploadViaApi(page.request, module, name, Buffer.from(sheetText('Löschen', [1, 2, 3])));
  await waitForStatus(page.request, module, sheet.id, 'ready');
  const questionIds = questionsOfSheet(sheet.id).map((question) => Number(question.id));
  expect(questionIds).toHaveLength(12);

  // Vorher: 8 des Moduls und 4 aus dem Blatt pro Ziel
  await page.goto(`${AI_URL}/module/${module}`);
  for (const figure of await page.locator('.objective-figures').all()) await expect(figure).toContainText('0% · 0 of 12 questions mastered');
  expect(await practiceCounts(page.request, module)).toEqual({ total: 36, byObjective: { 1: 12, 2: 12, 3: 12 } });

  // Eine Runde anfangen und offen lassen (eine Frage beantwortet)
  await page.goto(`${AI_URL}/module/${module}/practice`);
  await expect(counter(page)).toHaveText('Question 1 of 10');
  await answerRight(page);
  const openSheetItems = readDb(AI_DB_FILE, (db) => Number(db.prepare(`
    SELECT count(*) AS n FROM round_item ri JOIN practice_round r ON r.id = ri.round_id
    WHERE r.finished_at IS NULL AND ri.question_id IN (SELECT value FROM json_each(?))
      AND NOT EXISTS (SELECT 1 FROM answer a WHERE a.round_id = ri.round_id AND a.position = ri.position)
  `).get(JSON.stringify(questionIds))?.n));
  expect(openSheetItems, 'unbeantwortete Blatt-Fragen in der offenen Runde').toBeGreaterThan(0);

  // Löschen mit Bestätigung, die sagt, was alles verschwindet
  await page.goto(`${AI_URL}/module/${module}/files`);
  const item = sheetItem(page, name);
  await item.getByRole('button', { name: `Delete ${name}`, exact: true }).click();
  await expect(item.locator('.sheet-confirm-text')).toHaveText(`Delete ${name}? ${CONFIRM_TAIL}`);
  await expect(item.locator('.sheet-confirm-text')).toBeFocused();
  await item.getByRole('button', { name: 'Delete sheet' }).click();
  await expect(statusRegion(page)).toHaveText(`${name} is deleted.`);
  await expect(listHeading(page)).toHaveText('Your sheets (0)');
  expect((await listViaApi(page.request, module)).sheets).toEqual([]);

  // Datenbank: Blatt und Text weg, Fragen zurückgezogen und ohne Inhalt
  expect(sheetRow(sheet.id)).toBeNull();
  expect(storedText(sheet.id)).toBeNull();
  const emptied = questionsById(questionIds);
  expect(emptied).toHaveLength(12);
  for (const question of emptied) {
    expect(question, `Frage ${question.id}`).toMatchObject({ prompt: '', options: '[]', explanation: '', hint: null, sheet: null });
    expect(question.retired, `Frage ${question.id} zurückgezogen`).not.toBeNull();
  }
  expect(ownQuestions(email, module)).toEqual({});

  // Die offene Runde geht ohne die Blatt-Fragen weiter
  await page.goto(`${AI_URL}/module/${module}/practice`);
  await expect(counter(page)).toHaveText(`Question 2 of ${10 - openSheetItems}`);
  const rest = await playRoundInBrowser(page, 2);
  expect(rest.filter((question) => question.chips.some((chip) => chip.startsWith('from your sheet')))).toEqual([]);
  expect(rest.every((question) => question.prompt.startsWith('KI-Frage'))).toBe(true);
  // Nächste Runden: nur noch Fragen des Moduls
  for (let round = 0; round < 2; round++) {
    expect((await playRoundViaApi(page.request, module)).filter((entry) => entry.origin === 'sheet')).toEqual([]);
  }

  // Dashboard: wieder 8 pro Ziel
  expect(await practiceCounts(page.request, module)).toEqual({ total: 24, byObjective: { 1: 8, 2: 8, 3: 8 } });
  await page.goto(`${AI_URL}/module/${module}`);
  await expect(page.locator('.objective-figures')).toHaveCount(3);
  for (const figure of await page.locator('.objective-figures').all()) await expect(figure).toContainText(/ of 8 questions mastered/);
  expect(errors, 'Konsolenfehler').toEqual([]);
});

test('Löschen während des Zuordnens: Danach geht nichts mehr vom Blatt an die KI, es entstehen keine Fragen, das Blatt kommt nicht zurück', async ({ page }, testInfo) => {
  test.setTimeout(90_000);
  const errors = collectPageErrors(page);
  const module = claimModule();
  const email = schoolEmail(testInfo, 'quirin');
  await signInAs(page.request, email);
  await page.goto(`${AI_URL}/module/${module}/files`);
  await expect(listHeading(page)).toHaveText('Your sheets (0)');
  holdSheet(module, 'match');
  const name = 'Unterwegs.txt';
  await chooseAndUpload(page, { name, mimeType: 'text/plain', buffer: Buffer.from(sheetText('Unterwegs', [2])) });
  await expect(stateOf(page, name)).toHaveText(MATCHING, { timeout: 10_000 });
  const [sheet] = (await listViaApi(page.request, module)).sheets;

  const item = sheetItem(page, name);
  await item.getByRole('button', { name: `Delete ${name}`, exact: true }).click();
  await item.getByRole('button', { name: 'Delete sheet' }).click();
  await expect(statusRegion(page)).toHaveText(`${name} is deleted.`);
  await expect(listHeading(page)).toHaveText('Your sheets (0)');
  expect(fileStored(sheet.id), 'Original gelöscht').toBe(false);
  expect(storedText(sheet.id), 'gelesener Text gelöscht').toBeNull();

  // Die KI antwortet erst jetzt auf das Zuordnen
  releaseSheet(module, 'match');
  await expect.poll(() => jobsOfSheet(sheet.id).map((job) => job.status), { timeout: 15_000 }).not.toContain('running');
  await page.waitForTimeout(ONE_POLL_MS);
  expect(ownQuestions(email, module), 'keine Fragen aus dem gelöschten Blatt').toEqual({});
  expect(questionsOfSheet(sheet.id)).toEqual([]);
  await expect(listHeading(page)).toHaveText('Your sheets (0)');
  await page.reload();
  await expect(listHeading(page)).toHaveText('Your sheets (0)');
  // Nach dem Löschen schickt StudyMate den Inhalt des Blatts nicht noch einmal an die KI
  expect(sheetCalls(module).map((call) => `${call.step} «${call.title}»`), 'KI-Aufrufe für das gelöschte Blatt').toEqual(['match «Unterwegs»']);
  expect(errors, 'Konsolenfehler').toEqual([]);
});

test('Blatt gelöscht, während seine Frage offen ist (anderer Tab): Die Seite behauptet nicht, die Frage sei schon beantwortet', async ({ page, context }, testInfo) => {
  test.setTimeout(90_000);
  const errors = collectPageErrors(page);
  const module = claimModule();
  await signInAs(page.request, schoolEmail(testInfo, 'rosa'));
  await writeExercises(page.request, module);
  const name = 'Offen.txt';
  const sheet = await uploadViaApi(page.request, module, name, Buffer.from(sheetText('Offen', [1, 2, 3])));
  await waitForStatus(page.request, module, sheet.id, 'ready');

  // Die erste Frage beantworten (eine Runde mit Antworten bleibt), dann bis eine Frage aus dem Blatt kommt
  await page.goto(`${AI_URL}/module/${module}/practice`);
  for (let i = 0; i < 10; i++) {
    await expect(counter(page)).toHaveText(new RegExp(`^Question ${i + 1} of 10$`));
    if (i > 0 && (await shownQuestion(page)).prompt.startsWith('Blatt-Frage')) break;
    await answerRight(page);
    await page.getByRole('button', { name: 'Next question' }).click();
  }
  expect((await shownQuestion(page)).chips[1]).toBe(`from your sheet · ${name}`);

  // Im anderen Tab löschen
  const tab = await context.newPage();
  await tab.goto(`${AI_URL}/module/${module}/files`);
  const item = sheetItem(tab, name);
  await item.getByRole('button', { name: `Delete ${name}`, exact: true }).click();
  await item.getByRole('button', { name: 'Delete sheet' }).click();
  await expect(statusRegion(tab)).toHaveText(`${name} is deleted.`);
  await tab.close();

  // Zurück: Antwort auf die (gelöschte) Frage
  await page.getByRole('button', { name: RIGHT }).click();
  await page.getByRole('button', { name: 'Check answer' }).click();
  // Es geht ohne die gelöschte Frage weiter (mit einer Frage des Moduls oder, war sie die letzte
  // offene, mit dem Ende der Runde), ohne falsche Begründung
  const nextQuestion = page.locator('.question-title [lang="de"]', { hasText: /^KI-Frage / });
  await expect(nextQuestion.or(page.getByRole('region', { name: 'Round complete' }))).toBeVisible();
  await expect(page.locator('.question-title [lang="de"]', { hasText: /^Blatt-Frage / })).toHaveCount(0);
  // Meldungen erscheinen kurz verzögert (public/js/notice.js): etwas warten, dann prüfen
  await page.waitForTimeout(500);
  await page.screenshot({ path: screenshotPath('sheets-ai', `${testInfo.project.name}-deleted-while-open.png`), fullPage: true });
  await expect(page.locator('#notice-status'), 'falsche Begründung').not.toContainText('already answered');
  // Die Ablehnung der Antwort (409) meldet Chromium als Ladefehler; nur die ist erlaubt
  expect(errors.filter((error) => !/status of 409 .*\/answers\)$/.test(error)), 'Konsolenfehler').toEqual([]);
});

// ---------- Langsames Netz ----------

test('Langsames Netz: Eine Abfrage, die während des Hochladens oder Löschens unterwegs ist, ändert die Liste nicht zurück', async ({ page }, testInfo) => {
  test.setTimeout(90_000);
  const errors = collectPageErrors(page);
  const module = claimModule();
  await signInAs(page.request, schoolEmail(testInfo, 'sven'));
  // Ein Blatt bleibt beim Zuordnen hängen: Die Liste fragt alle 2 s nach
  holdSheet(module, 'match');
  await uploadViaApi(page.request, module, 'Hängt.txt', Buffer.from(sheetText('Hängt', [1])));
  // Antworten auf die Abfrage kommen 1,5 s später an (Zug, schwaches Netz); Hochladen und Löschen sind schnell
  await page.route((url) => url.pathname === '/api/sheets', async (route) => {
    if (route.request().method() !== 'GET') return route.continue();
    const response = await route.fetch();
    await new Promise((resolve) => {
      setTimeout(resolve, 1_500);
    });
    return route.fulfill({ response });
  });
  await page.addInitScript(() => {
    /** @type {string[]} */
    const headings = [];
    Object.defineProperty(window, '__headings', { value: headings });
    new MutationObserver(() => {
      const text = document.querySelector('#sheets-title')?.textContent ?? '';
      if (text && headings.at(-1) !== text) headings.push(text);
    }).observe(document, { subtree: true, childList: true, characterData: true });
  });
  await page.goto(`${AI_URL}/module/${module}/files`);
  await expect(listHeading(page)).toHaveText('Your sheets (1)');
  await expect(stateOf(page, 'Hängt.txt')).toHaveText(MATCHING, { timeout: 10_000 });

  // Hochladen, während eine Abfrage unterwegs ist
  const name = 'Neu.txt';
  await page.waitForRequest((request) => request.method() === 'GET' && new URL(request.url()).pathname === '/api/sheets');
  await fileInput(page).setInputFiles({ name, mimeType: 'text/plain', buffer: Buffer.from(sheetText('Neu', [1])) });
  await expect(statusRegion(page)).toHaveText(`${name} is uploaded. StudyMate is reading it now.`);
  await page.waitForTimeout(4_000);
  const headings = () => page.evaluate(() => /** @type {any} */ (window).__headings);
  expect(await headings(), 'Überschrift der Liste nach dem Hochladen').toEqual(['Your sheets (1)', 'Your sheets (2)']);

  // Löschen, während eine Abfrage unterwegs ist
  await expect(stateOf(page, name)).toHaveText(MATCHING);
  await page.waitForRequest((request) => request.method() === 'GET' && new URL(request.url()).pathname === '/api/sheets');
  const item = sheetItem(page, name);
  await item.getByRole('button', { name: `Delete ${name}`, exact: true }).click();
  await item.getByRole('button', { name: 'Delete sheet' }).click();
  await expect(statusRegion(page)).toHaveText(`${name} is deleted.`);
  await page.waitForTimeout(4_000);
  expect(await headings(), 'Überschrift der Liste nach dem Löschen').toEqual(['Your sheets (1)', 'Your sheets (2)', 'Your sheets (1)']);
  expect(errors, 'Konsolenfehler').toEqual([]);
});

// ---------- Ohne KI und Startseite ----------

test('Ohne KI: ehrliche Texte «not set up», keine Verarbeitung, keine Abfragen, Download bleibt; Startseite ohne «Scan your own material»', async ({ page }, testInfo) => {
  const errors = collectPageErrors(page);
  const sheetJobs = () => readDb(DB_FILE, (db) => Number(db.prepare("SELECT count(*) AS n FROM job WHERE kind = 'sheet'").get()?.n));
  const ownedQuestions = () => readDb(DB_FILE, (db) => Number(db.prepare('SELECT count(*) AS n FROM question WHERE owner_user_id IS NOT NULL').get()?.n));
  await signInAs(page.request, schoolEmail(testInfo, 'tom'), STUDYMATE_TEST_URL);
  await recordStates(page);
  const polls = countPolls(page);
  await page.goto(`${STUDYMATE_TEST_URL}/module/901/files`);
  await expect(listHeading(page)).toHaveText(/^Your sheets \(\d+\)$/);
  await expect(page.getByRole('main').locator('.sheets-note')).toHaveText(NO_AI_NOTE);
  await expect(page.getByText('Claude API')).toHaveCount(0);

  const name = `Ohne KI ${testInfo.project.name}.txt`;
  await fileInput(page).setInputFiles({ name, mimeType: 'text/plain', buffer: Buffer.from(sheetText('Ohne KI', [1, 2])) });
  await expect(statusRegion(page)).toHaveText(`${name} is uploaded.`, { timeout: 30_000 });
  await expect(stateOf(page, name)).toHaveText(NOT_SET_UP);
  const item = sheetItem(page, name);
  await expect(item.getByRole('link', { name: `Download ${name}`, exact: true })).toBeVisible();
  await expect(item.locator('.sheet-meta')).not.toContainText('original file deleted');
  await expect(item.getByRole('button', { name: /^(Read this sheet|Try again)/ })).toHaveCount(0);

  // Nichts passiert: keine Abfragen, kein Job, keine Fragen, derselbe Stand nach dem Neuladen
  const before = polls.n;
  await page.waitForTimeout(ONE_POLL_MS);
  expect(polls.n - before, 'keine Abfragen ohne KI').toBe(0);
  expect(await recordedStates(page, name)).toEqual([NOT_SET_UP]);
  const res = await page.request.get(`${STUDYMATE_TEST_URL}/api/sheets?module=901`);
  const body = await res.json();
  expect(body.reading).toBe(false);
  expect(body.sheets.find((/** @type {SheetInfo} */ sheet) => sheet.name === name))
    .toMatchObject({ status: 'received', error: null, matchedObjectives: null, questionCount: null, originalDeleted: false });
  expect(sheetJobs(), 'kein Job für Blätter').toBe(0);
  expect(ownedQuestions(), 'keine privaten Fragen').toBe(0);
  await page.reload();
  await expect(stateOf(page, name)).toHaveText(NOT_SET_UP);
  const session = await (await page.request.get(`${STUDYMATE_TEST_URL}/api/session`)).json();
  expect(session.features).toEqual({ exercises: false, sheets: false });

  // Startseite: keine Karte, die Lesen von Blättern verspricht
  const sessionLoaded = page.waitForResponse((response) => response.url().endsWith('/api/session'));
  await page.goto(STUDYMATE_TEST_URL);
  await sessionLoaded;
  await page.waitForLoadState('networkidle');
  await expect(page.getByRole('heading', { name: 'Scan your own material' })).toHaveCount(0);
  await expect(page.getByText('Upload a worksheet and StudyMate reads it')).toBeHidden();
  expect(errors, 'Konsolenfehler').toEqual([]);
});

test('Mit KI: Startseite zeigt «Scan your own material» als dritte Karte', async ({ page }) => {
  const errors = collectPageErrors(page);
  const session = await (await page.request.get(`${AI_URL}/api/session`)).json();
  expect(session.features).toEqual({ exercises: true, sheets: true });
  await page.goto(AI_URL);
  const cards = page.getByRole('region', { name: 'What StudyMate does' });
  await expect(cards.getByRole('heading', { level: 3 })).toHaveText(['Built around your module', 'Scan your own material', 'Study on the way']);
  const card = cards.getByRole('listitem').filter({ has: page.getByRole('heading', { name: 'Scan your own material' }) });
  await expect(card).toBeVisible();
  await expect(card.locator('p')).toHaveText('Upload a worksheet and StudyMate reads it, then writes new questions from it.');
  expect(errors, 'Konsolenfehler').toEqual([]);
});

// ---------- Layout und Zugänglichkeit ----------

for (const scheme of /** @type {const} */ (['light', 'dark'])) {
  test(`Layout und Zugänglichkeit (${scheme}): Liste mit Blättern in verschiedenen Zuständen, Lesen läuft, Löschen bestätigen, Üben mit Blatt-Chip`, async ({ page }, testInfo) => {
    test.setTimeout(240_000);
    const errors = collectPageErrors(page);
    await page.emulateMedia({ colorScheme: scheme });
    const project = testInfo.project.name;
    // Scrollleiste über alle Breiten nur in Hell: Die Farben ändern keine Masse
    const widths = scheme === 'light' ? widthsFor(project) : [];
    /** @param {string} name */
    const check = async (name) => {
      await settle(page);
      await page.evaluate(() => window.scrollTo({ top: 0, left: 0, behavior: 'instant' }));
      await page.screenshot({ path: screenshotPath('sheets-ai', `${project}-${scheme}-${name}.png`), fullPage: true });
      // Weich: Ein Befund verdeckt die übrigen Ansichten nicht (alle Bilder entstehen)
      expect.soft(await page.locator('h1').count(), `${name}: genau eine h1`).toBe(1);
      expect.soft(await widthsWithOverflow(page, widths), `${name}: Scrollleiste`).toEqual([]);
      // Das Dateifeld ist absichtlich 1 × 1 px (.visually-hidden); getippt wird auf die ganze Ablagefläche
      const small = (await smallTapTargets(page)).filter((target) => !(target.element === 'input «»' && target.width <= 1 && target.height <= 1));
      expect.soft(small, `${name}: Tippziele unter 44 × 44 px`).toEqual([]);
      expect.soft(await axeViolations(page), `${name}: axe`).toEqual([]);
      expect.soft(await overlappingElements(page), `${name}: Überlappungen`).toEqual([]);
      expect.soft(await unlabeledFields(page), `${name}: Felder ohne Beschriftung`).toEqual([]);
      // Rundgang von oben, sonst beginnt er beim zuletzt angeklickten Element
      await page.evaluate(() => {
        document.body.tabIndex = -1;
        document.body.focus({ preventScroll: true });
        document.body.removeAttribute('tabindex');
      });
      const tab = await tabThrough(page, 60);
      expect.soft(tab.stops, `${name}: erreichbare Elemente`).toBeGreaterThan(0);
      expect.soft(tab.invisible, `${name}: Fokus ohne sichtbaren Rahmen`).toEqual([]);
      expect.soft(tab.obscured, `${name}: Fokus unter der Kopfzeile`).toEqual([]);
    };

    const module = claimModule();
    await signInAs(page.request, schoolEmail(testInfo, `layout${scheme}`));
    // Ungelesen (hochgeladen, als die KI aus war), fertig mit Fragen, ohne passendes Ziel, gescheitert;
    // dann eins, das gerade gelesen wird
    aiOff();
    await uploadViaApi(page.request, module, 'Noch nicht gelesen.txt', Buffer.from(sheetText('Noch nicht gelesen', [1])));
    aiOn();
    const done = [
      await uploadViaApi(page.request, module, 'Netzwerk-Grundlagen.txt', Buffer.from(sheetText('Netzwerk-Grundlagen', [1, 3]))),
      await uploadViaApi(page.request, module, 'Ferienplanung.txt', Buffer.from('Ferienplanung\nKein Bezug zum Modul.\n')),
      await uploadViaApi(page.request, module, 'Leer.txt', Buffer.from(' \n \n')),
    ];
    await waitForStatus(page.request, module, done[0].id, 'ready');
    await waitForStatus(page.request, module, done[1].id, 'ready');
    await waitForStatus(page.request, module, done[2].id, 'failed');
    holdReading();
    const longName = 'Arbeitsblatt_Netzwerkdienste_DNS_und_DHCP_Kapitel_3.txt';
    const reading = await uploadViaApi(page.request, module, longName, Buffer.from(sheetText('Kapitel 3', [2])));
    await waitForStatus(page.request, module, reading.id, 'reading');

    await page.goto(`${AI_URL}/module/${module}/files`);
    await expect(listHeading(page)).toHaveText('Your sheets (5)');
    await expect(stateOf(page, longName)).toHaveText(READING);
    await expect(stateOf(page, 'Noch nicht gelesen.txt')).toHaveText(UNREAD);
    await expect(page.getByRole('button', { name: 'Read this sheet Noch nicht gelesen.txt', exact: true })).toBeVisible();
    await expect(stateOf(page, 'Leer.txt')).toHaveText(readFailed('empty'));
    await expect(page.getByRole('button', { name: 'Try again Leer.txt', exact: true })).toBeVisible();
    await expect(stateOf(page, 'Ferienplanung.txt')).toHaveText(noMatch(module));
    await check('list-reading');

    // Zuordnen läuft, Löschen-Bestätigung beim langen Namen offen
    holdSheet(module, 'match');
    releaseReading();
    await expect(stateOf(page, longName)).toHaveText(MATCHING, { timeout: 10_000 });
    const item = sheetItem(page, longName);
    await item.getByRole('button', { name: `Delete ${longName}`, exact: true }).click();
    await expect(item.locator('.sheet-confirm-text')).toHaveText(`Delete ${longName}? ${CONFIRM_TAIL}`);
    await check('list-matching-confirm');
    await item.getByRole('button', { name: 'Cancel', exact: true }).click();

    // Alles fertig
    releaseSheet(module, 'match');
    await expect(stateOf(page, longName)).toHaveText('Ready – 4 questions for learning objective 2. They come up in your next rounds.', { timeout: 15_000 });
    await check('list-ready');

    // Üben: Im Modul gibt es nur Fragen aus Blättern, die erste trägt den Chip
    await page.goto(`${AI_URL}/module/${module}/practice`);
    await expect(page.locator('.question-tags .chip').nth(1)).toHaveText(/^from your sheet · /);
    await check('practice-sheet-chip');
    await answerRight(page);
    await check('practice-sheet-result');
    expect(errors, 'Konsolenfehler').toEqual([]);
  });
}
