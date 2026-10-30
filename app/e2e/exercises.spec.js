// Übungen der KI (Schritt 8) im Browser: Bereich «Practice exercises» im Dashboard mit ehrlichem
// Zustand und echten Zahlen; mit Konto startet das Schreiben beim Nachschlagen, Teilergebnisse
// sind sofort übbar, ein Fehler zeigt «Try again» (schreibt nur, was fehlt), Gäste schreiben nichts,
// üben aber, was da ist. Beim Üben: Chip «Written by AI – not reviewed» und «Report a problem»
// (nur Tastatur, landet in der Datenbank). Die Karten der Startseite erscheinen nur mit KI.
// Ansagen in der Live-Region, leises Neuladen am Ende (Überschrift, Fokus, Scrollposition und ein
// getipptes Datum bleiben), eine einzige Abfrage-Schleife (alle 2 s, beim Warten seltener, nicht im
// Hintergrund-Tab), ehrliche Meldungen, wenn das Starten scheitert (Netz, Sitzung, Quote, Modul-Limit).
// Layout und Zugänglichkeit in Hell und Dunkel.
// Zwei Server: der gewohnte Test-Server ohne KI (tools/serve-studymate-test.js) und einer mit einer
// erfundenen KI (tools/serve-studymate-ai-test.js, gesteuert über e2e/ai-control.js). Die echte
// Claude API wird nie aufgerufen. Jeder Test auf dem KI-Server bekommt frische Module: Übungen gelten
// für alle Personen und bleiben bis zum Ende des Laufs.
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { expect, test } from '@playwright/test';
import { STUDYMATE_AI_TEST_URL, STUDYMATE_TEST_URL } from '../playwright.config.js';
import { AI_DB_FILE, AI_OUTBOX, claimModule, failOnce, hold, release, releaseAll } from './ai-control.js';
import {
  axeViolations, collectPageErrors, overlappingElements, screenshotPath, settle, smallTapTargets, tabThrough,
  unlabeledFields, widthsFor, widthsWithOverflow,
} from './layout-checks.js';
import { lastSignInLink } from './outbox.js';

const AI_URL = STUDYMATE_AI_TEST_URL;
/** Datenbank des Test-Servers ohne KI (tools/serve-studymate-test.js) */
const DB_FILE = path.resolve(import.meta.dirname, '..', 'test-results', 'e2e', 'studymate.db');
const AI_CHIP = 'Written by AI – not reviewed';
const AI_NOTE = 'Written by AI. No person has checked these questions yet. If something looks wrong, report it while you practise.';
const NOT_SET_UP = "Exercise writing isn't set up on this server.";
const DONE_24 = 'Wrote 24 practice exercises for all 3 learning objectives.';
const REFUSED = 'The AI declined to write exercises for some learning objectives.';
const LOOKING_UP = 'Looking up the official module description…';
const STOPPED = 'Writing the exercises stopped before all learning objectives were done.';
/** Gewollte Fehler beim Starten (Netz weg, 401, 429) meldet Chromium als Ladefehler; nur diese sind erlaubt */
const EXPECTED_START_ERROR = /^Failed to load resource: (net::ERR_INTERNET_DISCONNECTED|the server responded with a status of (401|429)\b).*\/api\/modules\/\d{3}\/exercises\)$/;
/** Ein Takt der Abfrage im Dashboard (2 s) und etwas Luft: so lange darf nichts passieren */
const ONE_POLL_MS = 2_500;

/** @typedef {import('@playwright/test').Page} Page */
/** @typedef {import('@playwright/test').APIRequestContext} APIRequestContext */

test.afterEach(() => {
  // Festgehaltene KI-Aufrufe nie liegen lassen, auch wenn ein Test scheitert
  releaseAll();
});

// ---------- Anmelden ----------

/**
 * Eindeutige Schuladresse für diesen Lauf (höchstens 3 Links pro Adresse).
 * @param {import('@playwright/test').TestInfo} testInfo
 * @param {string} first
 */
function schoolEmail(testInfo, first) {
  return `${first}.ki${testInfo.project.name}${testInfo.repeatEachIndex}${testInfo.retry}${Date.now().toString(36)}@stu.gbchur.ch`;
}

/** @param {string} base */
const jsonHeaders = (base) => ({ Origin: base, 'Content-Type': 'application/json' });

/**
 * Meldet einen Browser-Kontext an (Link anfordern und einlösen wie die Bestätigungsseite).
 * @param {APIRequestContext} request
 * @param {string} email
 * @param {string} [base] Server; der KI-Server hat eine eigene Outbox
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
 * @param {string} [base]
 */
async function becomeGuest(request, base = AI_URL) {
  const res = await request.post(`${base}/api/auth/sign-in/anonymous`, { headers: jsonHeaders(base), data: '{}' });
  expect(res.status(), 'Gast angelegt').toBe(200);
}

// ---------- Datenbank und API ----------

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

/** @param {string} module */
const target = (module) => `mv:${module}:1`;

/**
 * Jobs der KI für ein Modul, ältester zuerst
 * @param {string} module
 */
const jobsFor = (module) => readDb(AI_DB_FILE, (db) => db.prepare(`
  SELECT status, error, done, total FROM job WHERE kind = 'generate' AND target_key = ? ORDER BY id
`).all(target(module)).map((row) => ({ ...row })));

/**
 * Protokollierte KI-Aufrufe für ein Modul (Handlungsziel und Ergebnis), ältester zuerst
 * @param {string} module
 */
const callsFor = (module) => readDb(AI_DB_FILE, (db) => db.prepare(`
  SELECT objective_number AS objective, outcome FROM generation WHERE target_key = ? ORDER BY id
`).all(target(module)).map((row) => ({ ...row })));

/**
 * Aktive Fragen der KI pro Handlungsziel, z. B. { 1: 8, 3: 8 }
 * @param {string} module
 * @returns {Record<string, number>}
 */
const aiQuestionsFor = (module) => readDb(AI_DB_FILE, (db) => Object.fromEntries(db.prepare(`
  SELECT objective_number AS objective, count(*) AS n FROM question
  WHERE source = 'ai' AND module_number = ? AND retired_at IS NULL GROUP BY objective_number ORDER BY objective_number
`).all(module).map((row) => [String(row.objective), Number(row.n)])));

/**
 * Zustand der Übungen laut API (mit der Session des Kontexts)
 * @param {APIRequestContext} request
 * @param {string} module
 */
async function exercisesState(request, module) {
  const res = await request.get(`${AI_URL}/api/modules/${module}`);
  expect(res.status()).toBe(200);
  return (await res.json()).exercises;
}

/**
 * Lässt die KI ein Modul schreiben (über die API, mit Konto) und wartet, bis alles fertig ist.
 * @param {APIRequestContext} request
 * @param {string} module
 */
async function writeViaApi(request, module) {
  const res = await request.post(`${AI_URL}/api/modules/${module}/exercises`, { headers: jsonHeaders(AI_URL), data: '{}' });
  expect(res.status(), 'Schreiben gestartet').toBe(202);
  await expect.poll(async () => (await exercisesState(request, module)).state, { timeout: 15_000 }).toBe('done');
}

/**
 * Sammelt die Anfragen, die das Schreiben starten (POST …/exercises)
 * @param {Page} page
 */
function exerciseStarts(page) {
  /** @type {string[]} */
  const posts = [];
  page.on('request', (request) => {
    if (request.method() === 'POST' && /\/api\/modules\/\d{3}\/exercises$/.test(request.url())) posts.push(new URL(request.url()).pathname);
  });
  return posts;
}

// ---------- Seite ----------

/** @param {Page} page */
const panel = (page) => page.getByRole('region', { name: 'Practice exercises' });
/** @param {Page} page */
const panelState = (page) => panel(page).locator('.exercise-state');
/** @param {Page} page */
const counter = (page) => page.locator('.practice-counter');
/** @param {Page} page */
const aiChip = (page) => page.locator('.question-tags').getByText(AI_CHIP, { exact: true });
/** @param {Page} page */
const reportSummary = (page) => page.locator('summary', { hasText: 'Report a problem' });
/** @param {Page} page */
const reportStatus = (page) => page.locator('.report-status');

/**
 * Beantwortet die gezeigte Frage richtig (Maus) und wartet auf die Auswertung.
 * @param {Page} page
 * @param {RegExp} right Name der richtigen Option
 */
async function answerRight(page, right = /Richtige (KI-)?Antwort/) {
  await page.getByRole('button', { name: right }).click();
  await page.getByRole('button', { name: 'Check answer' }).click();
  await expect(page.locator('.feedback-title')).toHaveText('Correct.');
}

/**
 * Zeichnet auf, was die Seite ansagt (.module-live) und ob sie «Looking up …» zeigt (h1,
 * .module-status), mit dem Zeitpunkt, zu dem das Element wieder aus der Seite verschwindet.
 * Vor dem ersten page.goto aufrufen; gilt für alle Seiten des Tabs.
 * @param {Page} page
 */
async function recordChanges(page) {
  await page.addInitScript(() => {
    /** @type {Array<{ kind: string, text: string, el: Element, at: number, removedAt: number | null }>} */
    const log = [];
    Object.defineProperty(window, '__recorded', { value: log });
    new MutationObserver((mutations) => {
      for (const mutation of mutations) {
        for (const removed of mutation.removedNodes) {
          for (const entry of log) {
            if (entry.removedAt === null && removed.contains(entry.el)) entry.removedAt = performance.now();
          }
        }
        const target = mutation.target instanceof Element ? mutation.target : mutation.target.parentElement;
        for (const el of [target, ...mutation.addedNodes]) {
          if (!(el instanceof Element)) continue;
          const kind = el.matches('.module-live') ? 'live' : el.matches('.module-status') ? 'status' : el.matches('h1') ? 'h1' : null;
          const text = (el.textContent ?? '').trim();
          if (kind && text) log.push({ kind, text, el, at: performance.now(), removedAt: null });
        }
      }
    }).observe(document, { subtree: true, childList: true, characterData: true });
  });
}

/**
 * Aufgezeichnete Texte einer Art (gleiche Texte direkt hintereinander zählen einmal).
 * @param {Page} page
 * @param {'live' | 'status' | 'h1'} kind
 * @returns {Promise<Array<{ text: string, keptMs: number | null }>>} keptMs: so lange stand das
 *   Element danach noch in der Seite (null: steht noch)
 */
const recorded = (page, kind) => page.evaluate((wanted) => {
  /** @type {Array<{ kind: string, text: string, at: number, removedAt: number | null }>} */
  const log = /** @type {any} */ (window).__recorded;
  return log.filter((entry) => entry.kind === wanted)
    .map((entry) => ({ text: entry.text, keptMs: entry.removedAt === null ? null : Math.round(entry.removedAt - entry.at) }))
    .filter((entry, i, all) => i === 0 || entry.text !== all[i - 1].text);
}, kind);

/** @param {Page} page */
const clearRecorded = (page) => page.evaluate(() => {
  /** @type {any} */ (window).__recorded.length = 0;
});

/**
 * Zählt ab jetzt die Abfragen des Dashboards (GET /api/modules/:id).
 * @param {Page} page
 * @param {string} module
 */
function countPolls(page, module) {
  const polls = { n: 0 };
  page.on('request', (request) => {
    if (request.method() === 'GET' && new URL(request.url()).pathname === `/api/modules/${module}`) polls.n++;
  });
  return polls;
}

/** Datum in 30 Tagen als JJJJ-MM-TT (gültiges Prüfungsdatum) */
const examDateIn30Days = () => new Date(Date.now() + 30 * 24 * 60 * 60_000).toISOString().slice(0, 10);

/** @param {Page} page @param {string} module @param {number[]} objectives */
async function expectPractiseLinks(page, module, objectives) {
  for (const n of [1, 2, 3]) {
    const link = page.getByRole('link', { name: `Practise objective ${n}` });
    if (objectives.includes(n)) await expect(link).toHaveAttribute('href', `/module/${module}/practice?objective=${n}`);
    else await expect(link).toHaveCount(0);
  }
}

// ---------- Ohne KI ----------

test('Ohne KI: «isn\'t set up», kein Job, keine Karten auf der Startseite; Meldung auch zu Entwicklungsfragen', async ({ page }, testInfo) => {
  const errors = collectPageErrors(page);
  const starts = exerciseStarts(page);
  // Nur Jobs der Art «generate» (Übungen der KI); Arbeitsblätter haben eigene Jobs
  const generateJobs = () => readDb(DB_FILE, (db) => Number(db.prepare("SELECT count(*) AS n FROM job WHERE kind = 'generate'").get()?.n));
  expect(generateJobs(), 'auf dem Server ohne KI schreibt nie jemand Übungen').toBe(0);

  // Ohne Session, dann mit Konto: derselbe ehrliche Satz, nichts startet
  await page.goto(`${STUDYMATE_TEST_URL}/module/901`);
  await expect(panelState(page)).toHaveText(NOT_SET_UP);
  await signInAs(page.request, schoolEmail(testInfo, 'ohne'), STUDYMATE_TEST_URL);
  await page.reload();
  await expect(page.getByRole('link', { name: 'See progress' })).toBeVisible();
  await expect(panelState(page)).toHaveText(NOT_SET_UP);
  await expect(panel(page)).not.toContainText('Written by AI');
  await expect(panel(page).getByRole('button')).toHaveCount(0);
  // Die Entwicklungsfragen bleiben übbar
  await expect(page.getByRole('link', { name: 'Start practice' })).toBeVisible();
  await page.waitForTimeout(ONE_POLL_MS);
  expect(starts, 'kein Start ohne KI').toEqual([]);
  expect(generateJobs(), 'kein Job').toBe(0);
  const session = await (await page.request.get(`${STUDYMATE_TEST_URL}/api/session`)).json();
  expect(session.features).toEqual({ exercises: false, sheets: false });

  // Startseite ohne die Karten (sie behaupteten eine Funktion, die dieser Server nicht hat)
  const sessionLoaded = page.waitForResponse((res) => res.url().endsWith('/api/session'));
  await page.goto(STUDYMATE_TEST_URL);
  await sessionLoaded;
  await page.waitForLoadState('networkidle');
  await expect(page.locator('.feature-cards')).toBeHidden();
  await expect(page.getByRole('heading', { name: 'Built around your module' })).toHaveCount(0);
  await expect(page.getByRole('heading', { name: 'Study on the way' })).toHaveCount(0);

  // «Report a problem» gibt es auch bei Entwicklungsfragen (alles ausser Arbeitsblättern)
  await page.goto(`${STUDYMATE_TEST_URL}/module/901/practice?objective=3`);
  await expect(page.getByText('Development test question – not reviewed')).toBeVisible();
  await expect(aiChip(page)).toHaveCount(0);
  await answerRight(page);
  await reportSummary(page).click();
  await page.getByRole('radio', { name: 'Something else' }).check();
  await page.getByRole('button', { name: 'Send report' }).click();
  await expect(reportStatus(page)).toHaveText('Thanks – your report was saved.');
  expect(errors, 'Konsolenfehler').toEqual([]);
});

// ---------- Mit KI ----------

test('Mit KI, Konto: Nachschlagen startet das Schreiben, echte Zahlen, Teilergebnisse übbar, am Ende 24 Übungen', async ({ page }, testInfo) => {
  test.setTimeout(90_000);
  const errors = collectPageErrors(page);
  const module = claimModule();
  const dashboard = `${AI_URL}/module/${module}`;
  hold(module, 1);
  await signInAs(page.request, schoolEmail(testInfo, 'ada'));
  await recordChanges(page);
  const starts = exerciseStarts(page);
  const polls = countPolls(page, module);
  const started = page.waitForResponse((res) => res.url().endsWith(`/api/modules/${module}/exercises`));
  await page.goto(dashboard);
  expect((await started).status(), 'Schreiben gestartet').toBe(202);

  // Ziel 1 hängt: 0 von 3, noch nichts zu üben
  await expect(panelState(page)).toHaveText(`Writing practice exercises for M${module}… 0 of 3 learning objectives done.`);
  const bar = panel(page).locator('progress');
  await expect(bar).toHaveAttribute('max', '3');
  await expect(bar).toHaveJSProperty('value', 0);
  await expect(page.getByText(`There are no practice questions for M${module} yet.`)).toBeVisible();
  await expect(page.getByRole('link', { name: 'Start practice' })).toHaveCount(0);
  await expect(panel(page).getByRole('link')).toHaveCount(0);
  await expect.poll(() => jobsFor(module)).toEqual([{ status: 'running', error: null, done: 0, total: 3 }]);
  // Ab hier aufzeichnen (das erste Laden zeigt «Looking up …» zu Recht)
  await clearRecorded(page);

  // Ziel 1 fertig, Ziel 2 hängt: 1 von 3, 8 Übungen, schon übbar
  hold(module, 2);
  release(module, 1);
  await expect(panelState(page)).toHaveText(`Writing practice exercises for M${module}… 1 of 3 learning objectives done.`, { timeout: 10_000 });
  await expect(panel(page).locator('.exercise-sofar')).toHaveText('8 practice exercises for 1 of 3 learning objectives are written.');
  await expect(panel(page).locator('progress')).toHaveJSProperty('value', 1);
  await expect(panel(page).getByText(AI_NOTE)).toBeVisible();
  await expect(page.getByRole('link', { name: 'Start practice' })).toHaveAttribute('href', `/module/${module}/practice`);
  await expect(page.getByText(`There are no practice questions for M${module} yet.`)).toHaveCount(0);
  await expectPractiseLinks(page, module, [1]);
  // Die Zahlen stimmen mit der Datenbank und der API überein
  expect(aiQuestionsFor(module)).toEqual({ 1: 8 });
  expect(jobsFor(module)).toEqual([{ status: 'running', error: null, done: 1, total: 3 }]);
  expect(await exercisesState(page.request, module)).toMatchObject({ state: 'running', objectivesDone: 1, objectivesTotal: 3, written: 8 });
  // Angesagt wird nur der kurze Satz; die Seite lud leise neu (ohne «Looking up»)
  expect((await recorded(page, 'live')).map((entry) => entry.text)).toEqual(['1 of 3 learning objectives done.']);
  expect((await recorded(page, 'status')).map((entry) => entry.text), 'kein «Looking up» beim Neuladen').not.toContain(LOOKING_UP);
  expect(await recorded(page, 'h1'), 'Überschrift beim Neuladen nie ersetzt').toEqual([]);

  // Nach dem leisen Neuladen fragt nur eine Schleife nach, alle 2 s (nicht doppelt)
  let before = polls.n;
  await page.waitForTimeout(6_500);
  const inSixSeconds = polls.n - before;
  expect(inSixSeconds, 'Abfragen in 6,5 s').toBeGreaterThanOrEqual(2);
  expect(inSixSeconds, 'Abfragen in 6,5 s').toBeLessThanOrEqual(4);
  // Im Hintergrund-Tab fragt die Seite nicht nach, danach wieder
  await page.evaluate(() => Object.defineProperty(document, 'hidden', { configurable: true, get: () => true }));
  await page.waitForTimeout(300);
  before = polls.n;
  await page.waitForTimeout(4_500);
  expect(polls.n - before, 'Abfragen im Hintergrund-Tab').toBe(0);
  await page.evaluate(() => delete /** @type {any} */ (document).hidden);
  await expect.poll(() => polls.n - before, { timeout: 5_000 }).toBeGreaterThan(0);

  // Teilergebnisse üben, während die KI weiterschreibt
  await panel(page).getByRole('link', { name: 'Practise them' }).click();
  await expect(page).toHaveURL(`${dashboard}/practice`);
  await expect(counter(page)).toHaveText('Question 1 of 8');
  await expect(aiChip(page)).toBeVisible();
  await expect(page.locator('.chip-objective')).toHaveText('Objective 1');
  await expect(page.locator('.question-title')).toHaveAccessibleDescription(new RegExp(`Objective 1.*from the module.*${AI_CHIP}`));
  await expect(page.locator('.question-title [lang="de"]')).toHaveText(new RegExp(`^KI-Frage 1\\.\\d zu M${module}:`));
  await answerRight(page);
  await expect(reportSummary(page)).toBeVisible();

  // Zurück: läuft noch (1 von 3), startet nicht noch einmal
  await page.getByRole('link', { name: 'Exit practice' }).click();
  await expect(panelState(page)).toHaveText(`Writing practice exercises for M${module}… 1 of 3 learning objectives done.`);
  // Ein getipptes, noch nicht gespeichertes Datum mit dem Fokus im Feld
  const examDate = page.getByLabel(`Date of your next test in M${module}`);
  const typed = examDateIn30Days();
  await examDate.fill(typed);
  await expect(examDate).toBeFocused();
  const heading = await page.getByRole('heading', { level: 1 }).textContent();
  const scrollBefore = await page.evaluate(() => window.scrollY);
  await clearRecorded(page);

  // Nach der Freigabe fertig: leises Neuladen, Überschrift, Fokus, Scrollposition und Datum bleiben
  release(module, 2);
  await expect(panelState(page)).toHaveText(DONE_24, { timeout: 15_000 });
  await expect(panel(page).getByText(AI_NOTE)).toBeVisible();
  await expect(examDate).toHaveValue(typed);
  await expect(examDate).toBeFocused();
  await expect(page.locator('.exam-status')).toBeEmpty();
  // Scrollposition bleibt, soweit die Seite reicht: Fertig ist der Bereich kürzer als beim Schreiben
  const scrollAfter = await page.evaluate(() => ({ y: window.scrollY, max: document.documentElement.scrollHeight - window.innerHeight }));
  expect(Math.abs(scrollAfter.y - Math.min(scrollBefore, scrollAfter.max)), 'Scrollposition').toBeLessThanOrEqual(1);
  await expect(examDate).toBeInViewport();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(String(heading));
  expect(await recorded(page, 'h1'), 'Überschrift nie ersetzt').toEqual([]);
  expect(await recorded(page, 'status'), 'kein «Looking up»').toEqual([]);
  const announced = await recorded(page, 'live');
  expect(announced.map((entry) => entry.text)).toEqual([`Wrote 24 practice exercises for M${module}.`]);
  // Die Ansage muss stehen bleiben, sonst lesen Screenreader sie womöglich nicht mehr vor
  await expect.soft(page.locator('.module-live'), `Ansage nach dem leisen Neuladen (das Element mit der Ansage stand nur ${announced[0]?.keptMs} ms in der Seite)`)
    .toHaveText(`Wrote 24 practice exercises for M${module}.`, { timeout: 1_000 });
  await expect(panel(page).locator('progress')).toHaveCount(0);
  await expect(page.getByRole('link', { name: 'Start practice' })).toHaveAttribute('href', `/module/${module}/practice`);
  await expectPractiseLinks(page, module, [1, 2, 3]);
  expect(aiQuestionsFor(module)).toEqual({ 1: 8, 2: 8, 3: 8 });
  expect(jobsFor(module)).toEqual([{ status: 'done', error: null, done: 3, total: 3 }]);
  expect(callsFor(module)).toEqual([1, 2, 3].map((objective) => ({ objective, outcome: 'ok' })));

  // Fertig: keine Abfragen mehr; neu laden: fertig bleibt fertig, kein zweiter Start
  before = polls.n;
  await page.waitForTimeout(ONE_POLL_MS);
  expect(polls.n - before, 'Abfragen nach dem Ende').toBe(0);
  await page.reload();
  await expect(panelState(page)).toHaveText(DONE_24);
  await page.waitForTimeout(ONE_POLL_MS);
  expect(starts, 'genau ein Start').toEqual([`/api/modules/${module}/exercises`]);

  // Ein Handlungsziel gezielt üben: Fragen der KI zu genau diesem Ziel
  await page.getByRole('link', { name: 'Practise objective 3' }).click();
  await expect(counter(page)).toHaveText('Question 1 of 8');
  await expect(aiChip(page)).toBeVisible();
  await expect(page.locator('.question-title [lang="de"]')).toHaveText(new RegExp(`^KI-Frage 3\\.\\d zu M${module}:`));
  expect(errors, 'Konsolenfehler').toEqual([]);
});

test('Mit KI: Startseite zeigt «Built around your module», «Scan your own material» und «Study on the way»', async ({ page }) => {
  const errors = collectPageErrors(page);
  const session = await (await page.request.get(`${AI_URL}/api/session`)).json();
  // Mit KI liest der Server auch Arbeitsblätter (Schritt 10, sheets-ai.spec.js)
  expect(session.features).toEqual({ exercises: true, sheets: true });
  await page.goto(AI_URL);
  const cards = page.getByRole('region', { name: 'What StudyMate does' });
  await expect(cards).toBeVisible();
  await expect(cards.getByRole('heading', { level: 3 })).toHaveText(['Built around your module', 'Scan your own material', 'Study on the way']);
  await expect(cards).toContainText('Exercises follow the official learning objectives, not random internet questions.');
  await expect(cards).toContainText('Ten minutes on the train is enough for a full round of questions.');
  expect(errors, 'Konsolenfehler').toEqual([]);
});

test('Fehler beim Schreiben: Meldung mit echten Zahlen, Gast ohne «Try again», «Try again» per Tastatur schreibt nur, was fehlt', async ({ page, browser }, testInfo) => {
  test.setTimeout(90_000);
  const errors = collectPageErrors(page);
  const module = claimModule();
  const dashboard = `${AI_URL}/module/${module}`;
  failOnce(module, 2, 'refusal');
  await signInAs(page.request, schoolEmail(testInfo, 'bea'));
  await recordChanges(page);
  const starts = exerciseStarts(page);
  await page.goto(dashboard);

  await expect(panelState(page)).toHaveText(`${REFUSED} 2 of 3 learning objectives have exercises.`, { timeout: 15_000 });
  expect((await recorded(page, 'live')).map((entry) => entry.text)).toContain(STOPPED);
  const retry = panel(page).getByRole('button', { name: 'Try again' });
  await expect(retry).toBeVisible();
  await expect(panel(page).getByRole('link', { name: 'Practise the 16 practice exercises written so far' }))
    .toHaveAttribute('href', `/module/${module}/practice`);
  await expect(panel(page).getByText(AI_NOTE)).toBeVisible();
  await expect(page.getByRole('link', { name: 'Start practice' })).toBeVisible();
  await expectPractiseLinks(page, module, [1, 3]);
  expect(jobsFor(module)).toEqual([{ status: 'failed', error: 'refusal', done: 2, total: 3 }]);
  expect(aiQuestionsFor(module)).toEqual({ 1: 8, 3: 8 });

  // Ein Gast sieht denselben Stand, kann das Schreiben aber nicht neu starten
  const guestContext = await browser.newContext();
  try {
    const guest = await guestContext.newPage();
    await becomeGuest(guest.request);
    await guest.goto(dashboard);
    await expect(panelState(guest)).toHaveText(`${REFUSED} 2 of 3 learning objectives have exercises.`);
    await expect(panel(guest).getByRole('button')).toHaveCount(0);
    await expect(panel(guest).getByRole('link', { name: 'Practise the 16 practice exercises written so far' })).toBeVisible();
  } finally {
    await guestContext.close();
  }

  // «Try again» nur mit der Tastatur; der Fokus geht auf die Überschrift des Bereichs
  await retry.focus();
  await page.keyboard.press('Enter');
  const panelHeading = panel(page).getByRole('heading', { name: 'Practice exercises' });
  await expect(panelHeading).toBeFocused();
  await expect(panelState(page)).toHaveText(DONE_24, { timeout: 15_000 });
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(`M${module} - Testmodul Netzwerkdienste mit KI-Übungen`);
  // Das leise Neuladen behält den Fokus auf demselben Element (sonst fiele er auf die Seite zurück)
  const focused = await page.evaluate(() => {
    const el = document.activeElement;
    return el ? `${el.tagName.toLowerCase()}${el.id ? `#${el.id}` : ''}` : 'nichts';
  });
  await expect.soft(panelHeading, `Fokus nach dem leisen Neuladen (er liegt auf ${focused})`).toBeFocused({ timeout: 1_000 });
  await expectPractiseLinks(page, module, [1, 2, 3]);
  expect(starts, 'Start beim Nachschlagen und «Try again»').toEqual([`/api/modules/${module}/exercises`, `/api/modules/${module}/exercises`]);
  expect(jobsFor(module)).toEqual([
    { status: 'failed', error: 'refusal', done: 2, total: 3 },
    { status: 'done', error: null, done: 3, total: 3 },
  ]);
  // Der zweite Lauf ruft die KI nur für Ziel 2 auf
  expect(callsFor(module)).toEqual([
    { objective: 1, outcome: 'ok' }, { objective: 2, outcome: 'refusal' }, { objective: 3, outcome: 'ok' }, { objective: 2, outcome: 'ok' },
  ]);
  expect(aiQuestionsFor(module)).toEqual({ 1: 8, 2: 8, 3: 8 });
  expect(errors, 'Konsolenfehler').toEqual([]);
});

test('Ratenlimit: Das Dashboard sagt ehrlich, dass später weitergeschrieben wird', async ({ page }, testInfo) => {
  const errors = collectPageErrors(page);
  const module = claimModule();
  failOnce(module, 1, 'rate_limited');
  await signInAs(page.request, schoolEmail(testInfo, 'cleo'));
  await page.goto(`${AI_URL}/module/${module}`);
  const polls = countPolls(page, module);
  await expect(panelState(page)).toHaveText('The AI service is busy right now. StudyMate tries again in a moment.', { timeout: 10_000 });
  await expect(panel(page).getByRole('button')).toHaveCount(0);
  await expect(page.locator('.module-live')).toHaveText('Exercise writing is waiting.');
  // Beim Warten fragt die Seite nur alle 30 s nach
  const before = polls.n;
  await page.waitForTimeout(5_000);
  expect(polls.n - before, 'Abfragen in 5 s beim Warten').toBe(0);
  const [job] = readDb(AI_DB_FILE, (db) => db.prepare(`
    SELECT status, error, attempts, next_attempt_at FROM job WHERE target_key = ?
  `).all(target(module)));
  expect(job).toMatchObject({ status: 'queued', error: 'rate_limited', attempts: 1 });
  expect(Date.parse(String(job.next_attempt_at)), 'nächster Versuch später').toBeGreaterThan(Date.now() + 10_000);
  expect(errors, 'Konsolenfehler').toEqual([]);
});

test('Abgelehnte Anfrage: Das Schreiben hört sofort ganz auf, «Try again» schreibt alles', async ({ page }, testInfo) => {
  const errors = collectPageErrors(page);
  const module = claimModule();
  failOnce(module, 1, 'rejected');
  await signInAs(page.request, schoolEmail(testInfo, 'finn'));
  await page.goto(`${AI_URL}/module/${module}`);
  await expect(panelState(page)).toHaveText('The AI service rejected the request. 0 of 3 learning objectives have exercises.', { timeout: 15_000 });
  await expect(panel(page).getByRole('link')).toHaveCount(0);
  await expect(panel(page).getByText(AI_NOTE)).toHaveCount(0);
  await expect(page.getByRole('link', { name: 'Start practice' })).toHaveCount(0);
  expect(callsFor(module), 'nach der Ablehnung keine weiteren Aufrufe').toEqual([{ objective: 1, outcome: 'rejected' }]);
  expect(jobsFor(module)).toEqual([{ status: 'failed', error: 'rejected', done: 0, total: 3 }]);

  await panel(page).getByRole('button', { name: 'Try again' }).click();
  await expect(panelState(page)).toHaveText(DONE_24, { timeout: 15_000 });
  await expect(page.getByRole('link', { name: 'Start practice' })).toBeVisible();
  await expectPractiseLinks(page, module, [1, 2, 3]);
  expect(callsFor(module)).toEqual([
    { objective: 1, outcome: 'rejected' }, { objective: 1, outcome: 'ok' }, { objective: 2, outcome: 'ok' }, { objective: 3, outcome: 'ok' },
  ]);
  expect(errors, 'Konsolenfehler').toEqual([]);
});

test('Starten scheitert: ehrliche Meldung statt «Starting…» (Netz weg mit «Try again», Sitzung abgelaufen)', async ({ page }, testInfo) => {
  const errors = collectPageErrors(page);
  await signInAs(page.request, schoolEmail(testInfo, 'gina'));

  // Netz weg beim Start: Meldung und «Try again», das dann wirklich startet
  const module = claimModule();
  const startUrl = `**/api/modules/${module}/exercises`;
  await page.route(startUrl, (route) => route.abort('internetdisconnected'));
  await page.goto(`${AI_URL}/module/${module}`);
  const offline = "Exercise writing couldn't be started. Check your connection.";
  await expect(panelState(page)).toHaveText(offline);
  await expect(page.locator('.module-live')).toHaveText(offline);
  expect(jobsFor(module)).toEqual([]);
  await page.unroute(startUrl);
  await panel(page).getByRole('button', { name: 'Try again' }).click();
  await expect(panelState(page)).toHaveText(DONE_24, { timeout: 15_000 });
  expect(jobsFor(module)).toEqual([{ status: 'done', error: null, done: 3, total: 3 }]);

  // Die Sitzung endet zwischen Nachschlagen und Start (abgemeldet): 401, kein Job
  const other = claimModule();
  await page.route(`**/api/modules/${other}/exercises`, async (route) => {
    const out = await page.request.post(`${AI_URL}/api/auth/sign-out`, { headers: jsonHeaders(AI_URL), data: '{}' });
    expect(out.status(), 'abgemeldet').toBe(200);
    await route.continue();
  });
  await page.goto(`${AI_URL}/module/${other}`);
  await expect(panelState(page)).toHaveText('Your session has ended. Reload the page to sign in again.');
  await expect(panel(page).getByRole('button')).toHaveCount(0);
  expect(jobsFor(other)).toEqual([]);
  expect(errors.filter((error) => !EXPECTED_START_ERROR.test(error)), 'Konsolenfehler').toEqual([]);
});

test('Quote: Nach 5 Starts in 24 Stunden sagt das Dashboard, dass es erst später wieder geht', async ({ page }, testInfo) => {
  const errors = collectPageErrors(page);
  await signInAs(page.request, schoolEmail(testInfo, 'hugo'));
  for (let i = 0; i < 5; i++) {
    const res = await page.request.post(`${AI_URL}/api/modules/${claimModule()}/exercises`, { headers: jsonHeaders(AI_URL), data: '{}' });
    expect(res.status(), `Start ${i + 1}`).toBe(202);
  }
  const module = claimModule();
  await page.goto(`${AI_URL}/module/${module}`);
  const text = "You've started exercise writing 5 times in the last 24 hours. Try again later.";
  await expect(panelState(page)).toHaveText(text);
  await expect(page.locator('.module-live')).toHaveText(text);
  await expect(panel(page).getByRole('button')).toHaveCount(0);
  expect(jobsFor(module)).toEqual([]);
  expect(errors.filter((error) => !EXPECTED_START_ERROR.test(error)), 'Konsolenfehler').toEqual([]);
});

test('Modul-Limit: Nach 3 Läufen für ein Modul in 24 Stunden startet «Try again» keinen vierten', async ({ page, browser }, testInfo) => {
  test.setTimeout(90_000);
  const errors = collectPageErrors(page);
  const module = claimModule();
  // Drei gescheiterte Läufe eines anderen Kontos (das Limit gilt für alle zusammen)
  const writer = await browser.newContext();
  try {
    await signInAs(writer.request, schoolEmail(testInfo, 'ida'));
    for (let i = 0; i < 3; i++) {
      failOnce(module, 2, 'refusal');
      const res = await writer.request.post(`${AI_URL}/api/modules/${module}/exercises`, { headers: jsonHeaders(AI_URL), data: '{}' });
      expect(res.status(), `Lauf ${i + 1}`).toBe(202);
      await expect.poll(async () => (await exercisesState(writer.request, module)).state, { timeout: 15_000 }).toBe('failed');
    }
  } finally {
    await writer.close();
  }
  await signInAs(page.request, schoolEmail(testInfo, 'jana'));
  await page.goto(`${AI_URL}/module/${module}`);
  await expect(panelState(page)).toHaveText(`${REFUSED} 2 of 3 learning objectives have exercises.`);
  await panel(page).getByRole('button', { name: 'Try again' }).click();
  const text = `Exercise writing for M${module} was already tried several times in the last 24 hours. Try again later.`;
  await expect(panelState(page)).toHaveText(text);
  await expect(page.locator('.module-live')).toHaveText(text);
  await expect(panel(page).getByRole('button')).toHaveCount(0);
  expect(jobsFor(module).map((job) => job.status)).toEqual(['failed', 'failed', 'failed']);
  expect(errors.filter((error) => !EXPECTED_START_ERROR.test(error)), 'Konsolenfehler').toEqual([]);
});

test('Gast mit KI: Hinweis zum Anmelden, kein Job; sind Übungen da, übt auch der Gast', async ({ page, browser }, testInfo) => {
  test.setTimeout(90_000);
  const errors = collectPageErrors(page);
  const module = claimModule();
  const dashboard = `${AI_URL}/module/${module}`;
  const signInText = `No exercises have been written for M${module} yet. Sign in with your school email to have StudyMate write them.`;
  const starts = exerciseStarts(page);

  // Ohne Session und als Gast: Hinweis, kein Start
  await page.goto(dashboard);
  await expect(panelState(page)).toHaveText(signInText);
  await becomeGuest(page.request);
  await page.reload();
  await expect(page.getByRole('link', { name: 'See progress' })).toBeVisible();
  await expect(panelState(page)).toHaveText(signInText);
  await expect(panel(page).getByRole('button')).toHaveCount(0);
  await page.waitForTimeout(ONE_POLL_MS);
  expect(starts, 'Gäste starten nichts').toEqual([]);
  expect(jobsFor(module), 'kein Job').toEqual([]);
  // Auch direkt über die API nicht
  const forbidden = await page.request.post(`${AI_URL}/api/modules/${module}/exercises`, { headers: jsonHeaders(AI_URL), data: '{}' });
  expect(forbidden.status()).toBe(403);
  expect(jobsFor(module)).toEqual([]);

  // Ein Konto in einem anderen Browser lässt schreiben
  const writerEmail = schoolEmail(testInfo, 'dora');
  const writer = await browser.newContext();
  try {
    await signInAs(writer.request, writerEmail);
    await writeViaApi(writer.request, module);
  } finally {
    await writer.close();
  }
  const requestedBy = readDb(AI_DB_FILE, (db) => db.prepare(`
    SELECT u.email FROM job j JOIN "user" u ON u.id = j.requested_by WHERE j.target_key = ?
  `).all(target(module)).map((row) => row.email));
  expect(requestedBy).toEqual([writerEmail]);

  // Der Gast sieht die Übungen und übt sie
  await page.reload();
  await expect(panelState(page)).toHaveText(DONE_24);
  await expect(panel(page).getByText(AI_NOTE)).toBeVisible();
  await expectPractiseLinks(page, module, [1, 2, 3]);
  await page.getByRole('link', { name: 'Start practice' }).click();
  await expect(counter(page)).toHaveText('Question 1 of 10');
  await expect(aiChip(page)).toBeVisible();
  await answerRight(page);
  await expect(reportSummary(page)).toBeVisible();
  expect(starts, 'Gäste starten nichts').toEqual([]);
  expect(errors, 'Konsolenfehler').toEqual([]);
});

test('«Report a problem»: nur Tastatur, ohne Grund ein Hinweis, die Meldung landet in der Datenbank', async ({ page }, testInfo) => {
  const errors = collectPageErrors(page);
  const module = claimModule();
  const email = schoolEmail(testInfo, 'emil');
  await signInAs(page.request, email);
  await writeViaApi(page.request, module);
  await page.goto(`${AI_URL}/module/${module}/practice?objective=2`);
  await expect(counter(page)).toHaveText('Question 1 of 8');
  await expect(aiChip(page)).toBeVisible();
  const prompt = await page.locator('.question-title [lang="de"]').textContent();

  // Antwort mit der Tastatur: Buchstabe der richtigen Option, dann Enter
  const options = await page.locator('.answer-option .answer-text').allTextContents();
  const right = options.findIndex((option) => option.startsWith('Richtige KI-Antwort'));
  await page.locator('.answer-option').first().focus();
  await page.keyboard.press('ABCD'[right]);
  await page.keyboard.press('Enter');
  await expect(page.locator('.feedback-title')).toHaveText('Correct.');
  await expect(page.getByRole('button', { name: 'Next question' })).toBeFocused();
  // Vor dem Antworten gibt es nichts zu melden; danach steht die Meldung direkt hinter «Next question»
  const summary = reportSummary(page);
  await page.keyboard.press('Tab');
  await expect(summary).toBeFocused();
  await expect(page.locator('details.report-box')).not.toHaveAttribute('open');
  await page.keyboard.press('Enter');
  await expect(page.locator('details.report-box')).toHaveAttribute('open', '');
  const reasons = page.getByRole('group', { name: "What's wrong with this question?" });
  await expect(reasons.getByRole('radio')).toHaveCount(3);

  // Ohne Grund absenden: Hinweis, Fokus auf den ersten Grund, nichts gespeichert
  await page.keyboard.press('Tab');
  await expect(page.getByRole('radio', { name: 'The marked answer is wrong' })).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(page.getByRole('button', { name: 'Send report' })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(reportStatus(page)).toHaveText('Choose what is wrong first.');
  await expect(page.getByRole('radio', { name: 'The marked answer is wrong' })).toBeFocused();
  /** @param {string} who */
  const reportsOf = (who) => readDb(AI_DB_FILE, (db) => db.prepare(`
    SELECT r.reason, q.prompt, q.source, q.objective_number AS objective FROM report r
    JOIN question q ON q.id = r.question_id JOIN "user" u ON u.id = r.user_id WHERE u.email = ?
  `).all(who).map((row) => ({ ...row })));
  expect(reportsOf(email)).toEqual([]);

  // Pfeiltaste wählt «unclear», Tab und Enter senden
  await page.keyboard.press('ArrowDown');
  const unclear = page.getByRole('radio', { name: 'The question is unclear' });
  await expect(unclear).toBeFocused();
  await expect(unclear).toBeChecked();
  await page.keyboard.press('Tab');
  await page.keyboard.press('Enter');
  await expect(reportStatus(page)).toHaveText('Thanks – your report was saved.');
  await expect(reportStatus(page)).toHaveRole('status');
  expect(reportsOf(email)).toEqual([{ reason: 'unclear', prompt, source: 'ai', objective: 2 }]);

  // Noch einmal mit anderem Grund: dieselbe Meldung, neuer Grund
  await page.keyboard.press('Shift+Tab');
  await expect(unclear).toBeFocused();
  await page.keyboard.press('ArrowUp');
  await expect(page.getByRole('radio', { name: 'The marked answer is wrong' })).toBeChecked();
  await page.keyboard.press('Tab');
  await page.keyboard.press('Enter');
  await expect.poll(() => reportsOf(email)).toEqual([{ reason: 'wrong_answer', prompt, source: 'ai', objective: 2 }]);
  await expect(reportStatus(page)).toHaveText('Thanks – your report was saved.');
  expect(errors, 'Konsolenfehler').toEqual([]);
});

// ---------- Layout und Zugänglichkeit ----------

for (const scheme of /** @type {const} */ (['light', 'dark'])) {
  test(`Layout und Zugänglichkeit (${scheme}): Startseite mit Karten, Dashboard beim Schreiben, fertig und gescheitert, Üben mit Meldung`, async ({ page }, testInfo) => {
    test.setTimeout(240_000);
    const errors = collectPageErrors(page);
    await page.emulateMedia({ colorScheme: scheme });
    const project = testInfo.project.name;
    // Scrollleiste über alle Breiten nur in Hell: Die Farben ändern keine Masse
    const widths = scheme === 'light' ? widthsFor(project) : [];
    /** @param {string} name */
    const check = async (name) => {
      await settle(page);
      await page.screenshot({ path: screenshotPath('exercises', `${project}-${scheme}-${name}.png`), fullPage: true });
      expect(await page.locator('h1').count(), `${name}: genau eine h1`).toBe(1);
      expect(await widthsWithOverflow(page, widths), `${name}: Scrollleiste`).toEqual([]);
      expect(await smallTapTargets(page), `${name}: Tippziele unter 44 × 44 px`).toEqual([]);
      expect(await axeViolations(page), `${name}: axe`).toEqual([]);
      expect(await overlappingElements(page), `${name}: Überlappungen`).toEqual([]);
      expect(await unlabeledFields(page), `${name}: Felder ohne Beschriftung`).toEqual([]);
      // Rundgang von oben, sonst beginnt er beim zuletzt angeklickten Element (z. B. «Send report» am Ende)
      await page.evaluate(() => {
        document.body.tabIndex = -1;
        document.body.focus({ preventScroll: true });
        document.body.removeAttribute('tabindex');
      });
      const tab = await tabThrough(page, 60);
      expect(tab.stops, `${name}: erreichbare Elemente`).toBeGreaterThan(0);
      expect(tab.invisible, `${name}: Fokus ohne sichtbaren Rahmen`).toEqual([]);
      expect(tab.obscured, `${name}: Fokus unter der Kopfzeile`).toEqual([]);
    };

    await page.goto(AI_URL);
    await expect(page.getByRole('region', { name: 'What StudyMate does' })).toBeVisible();
    await check('home-cards');

    // Schreiben läuft: Ziel 1 fertig, Ziel 2 hängt
    const module = claimModule();
    hold(module, 2);
    await signInAs(page.request, schoolEmail(testInfo, `layout${scheme}`));
    await page.goto(`${AI_URL}/module/${module}`);
    await expect(panelState(page)).toHaveText(`Writing practice exercises for M${module}… 1 of 3 learning objectives done.`, { timeout: 10_000 });
    await expect(page.getByRole('link', { name: 'Start practice' })).toBeVisible();
    await check('dashboard-running');

    release(module, 2);
    await expect(panelState(page)).toHaveText(DONE_24, { timeout: 15_000 });
    await check('dashboard-done');

    // Üben: Frage der KI beantwortet, Meldung offen, ohne Grund abgeschickt
    await page.goto(`${AI_URL}/module/${module}/practice?objective=1`);
    await expect(aiChip(page)).toBeVisible();
    await check('practice-question');
    await answerRight(page);
    await reportSummary(page).click();
    await page.getByRole('button', { name: 'Send report' }).click();
    await expect(reportStatus(page)).toHaveText('Choose what is wrong first.');
    await check('practice-report');
    await page.getByRole('radio', { name: 'Something else' }).check();
    await page.getByRole('button', { name: 'Send report' }).click();
    await expect(reportStatus(page)).toHaveText('Thanks – your report was saved.');
    await check('practice-report-saved');

    // Gescheitert: Ziel 2 abgelehnt
    const failing = claimModule();
    failOnce(failing, 2, 'refusal');
    await page.goto(`${AI_URL}/module/${failing}`);
    await expect(panelState(page)).toHaveText(`${REFUSED} 2 of 3 learning objectives have exercises.`, { timeout: 15_000 });
    await check('dashboard-failed');
    expect(errors, 'Konsolenfehler').toEqual([]);
  });
}
