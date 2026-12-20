// Fortschritt im Browser (Schritt 7): Kennzahlen auf dem Dashboard und die Fortschrittsseite zeigen
// dieselben Zahlen, nachgerechnet aus den gespielten Antworten; leere Zustände mit und ohne Session;
// Prüfungsdatum setzen, ändern, entfernen und in der Vergangenheit, auch nur mit der Tastatur;
// Test readiness nur mit Datum und ab 20 Antworten, nirgends «On track»; «See my progress» nach der
// Runde; Layout und Zugänglichkeit in Hell und Dunkel.
// Daten: 12 erfundene Fragen zu 901 (je 4 pro Handlungsziel, die richtige Option heisst «Richtige
// Antwort N»). Gespielt wird über die API der Seite (mit ihrer Session), wie in practice.spec.js.
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { expect, test } from '@playwright/test';
import { STUDYMATE_TEST_URL } from '../playwright.config.js';
import {
  WCAG_TEXT_SPACING, axeViolations, collectPageErrors, overlappingElements, screenshotPath, settle, smallTapTargets,
  tabThrough, unlabeledFields, widthsFor, widthsWithOverflow,
} from './layout-checks.js';

const MODULE_901 = `${STUDYMATE_TEST_URL}/module/901`;
const PROGRESS_901 = `${MODULE_901}/progress`;
const LEAD_901 = 'Where you stand in M901 - Testmodul Serverdienste einrichten.';
/** Datenbank des Test-Servers (tools/serve-studymate-test.js) */
const DB_FILE = path.resolve(import.meta.dirname, '..', 'test-results', 'e2e', 'studymate.db');
const DAY = 24 * 60 * 60_000;
const WEEKDAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];

/** @typedef {import('@playwright/test').Page} Page */
/** @typedef {import('@playwright/test').Locator} Locator */
/** @typedef {{ objective: number, answers: boolean[] }} PlannedRound true: richtig, false: falsch */

// Spielplan mit Handrechnung. Falsch nur als letzte Antwort einer Runde: Dann kommt die Frage in
// dieser Runde nicht wieder (keine Wiederholung am Rundenende), jede Runde hat genau 4 Antworten.
// Gemeistert = zweimal richtig in verschiedenen Runden; falsch = eine Stufe zurück.
/** @type {PlannedRound[]} */
const PLAN_20 = [
  { objective: 1, answers: [true, true, true, true] }, //   R1: Ziel 1 alle vertraut
  { objective: 1, answers: [true, true, true, true] }, //   R2: Ziel 1 alle gemeistert → 4 von 4 = 100 %, Mastered
  { objective: 2, answers: [true, true, true, true] }, //   R3: Ziel 2 alle vertraut
  { objective: 2, answers: [true, true, true, false] }, //  R4: Ziel 2 drei gemeistert, eine zurück auf neu → 75 %, In progress
  { objective: 3, answers: [true, true, true, false] }, //  R5: Ziel 3 drei vertraut, eine bleibt neu → 0 %, In progress
];
/** Stufe nach jeder Antwort, wie der Plan sie ergibt (0 neu, 1 vertraut, 2 gemeistert) */
const STAGES_20 = [[1, 1, 1, 1], [2, 2, 2, 2], [1, 1, 1, 1], [2, 2, 2, 0], [1, 1, 1, 0]];
// Nach PLAN_20 von Hand:
//   Antworten 20, davon richtig 4 + 4 + 4 + 3 + 3 = 18 → 18 × 100 / 20 = 90 %
//   Overall progress = (100 + 75 + 0) / 3 = 58,33 → 58 %; Topics mastered 1 of 3 (nur Ziel 1 ab 80 %)
//   Test readiness = 58 × 18 / 20 = 52,2 → 52 % (die letzten 20 Antworten sind alle 20)
const EXPECTED_20 = {
  answered: 20, correct: 18, accuracy: 90, overall: 58, topics: 1, recentCorrect: 18, readiness: 52,
  objectives: [
    { status: 'Mastered', figures: '100% · 4 of 4 questions mastered' },
    { status: 'In progress', figures: '75% · 3 of 4 questions mastered' },
    { status: 'In progress', figures: '0% · 0 of 4 questions mastered' },
  ],
};
// Danach R6: Ziel 3 alles richtig → die drei vertrauten werden gemeistert (R5 ist beendet).
//   Antworten 24, richtig 22 → 2200 / 24 = 91,67 → 91 %
//   Ziel 3: 3 von 4 = 75 %; Overall = (100 + 75 + 75) / 3 = 83,33 → 83 %; Topics mastered weiterhin 1
//   Letzte 20 = Antworten 5–24 (R1 fällt heraus): richtig 4 + 4 + 3 + 3 + 4 = 18 → 83 × 18 / 20 = 74,7 → 74 %
/** @type {PlannedRound[]} */
const PLAN_R6 = [{ objective: 3, answers: [true, true, true, true] }];
const EXPECTED_24 = {
  answered: 24, correct: 22, accuracy: 91, overall: 83, topics: 1, recentCorrect: 18, readiness: 74,
  objectives: [
    { status: 'Mastered', figures: '100% · 4 of 4 questions mastered' },
    { status: 'In progress', figures: '75% · 3 of 4 questions mastered' },
    { status: 'In progress', figures: '75% · 3 of 4 questions mastered' },
  ],
};

/**
 * Macht den Browser zum Gast (jeder Test bekommt einen eigenen).
 * @param {Page} page
 */
async function continueAsGuest(page) {
  await page.goto(`${STUDYMATE_TEST_URL}/login`);
  await page.getByRole('link', { name: 'Continue without signing in' }).click();
  await expect(page).toHaveURL(`${STUDYMATE_TEST_URL}/`);
  await expect.poll(async () => {
    const session = await (await page.request.get(`${STUDYMATE_TEST_URL}/api/session`)).json();
    return session.user?.isGuest;
  }).toBe(true);
}

/** Heute in Zürich (JJJJ-MM-TT), wie der Server rechnet */
function zurichToday() {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Zurich', year: 'numeric', month: '2-digit', day: '2-digit' })
    .format(new Date());
}

/**
 * @param {string} day JJJJ-MM-TT
 * @param {number} n
 */
const addDays = (day, n) => new Date(Date.parse(`${day}T00:00:00Z`) + n * DAY).toISOString().slice(0, 10);

/**
 * Datum, wie die Seite es zeigt («Thu 12 Nov 2026» und «12 Nov 2026»). Im Browser gerechnet, damit
 * dieselben Sprachdaten gelten (z. B. «Sep» oder «Sept»).
 * @param {Page} page
 * @param {string} isoDate
 */
const shownDates = (page, isoDate) => page.evaluate((iso) => {
  const date = new Date(`${iso}T00:00:00Z`);
  return {
    long: new Intl.DateTimeFormat('en-GB', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }).format(date),
    short: new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }).format(date),
  };
}, isoDate);

/**
 * Spielt Runden nach Plan über die API der Seite und gibt pro Runde ihre Kennung und die Stufen
 * nach jeder Antwort zurück.
 * @param {Page} page
 * @param {PlannedRound[]} plan
 * @returns {Promise<Array<{ id: string, stages: number[] }>>}
 */
function playRounds(page, plan) {
  return page.evaluate(async (rounds) => {
    /** @param {string} url @param {unknown} body */
    const post = async (url, body) => {
      const res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      if (!res.ok) throw new Error(`${url}: Status ${res.status}`);
      return res.json();
    };
    const played = [];
    for (const { objective, answers } of rounds) {
      let { round } = await post('/api/practice/rounds', { module: '901', objective });
      const id = round.id;
      const stages = [];
      for (const right of answers) {
        if (!round?.current) throw new Error(`Runde zu Ziel ${objective} ist zu kurz`);
        const prefix = right ? 'Richtige Antwort' : 'Falsche Antwort';
        const choice = round.current.options.findIndex((/** @type {string} */ option) => option.startsWith(prefix));
        let result;
        ({ round, result } = await post(`/api/practice/rounds/${id}/answers`, {
          position: round.current.position, choice, clientId: crypto.randomUUID(),
        }));
        stages.push(result.stageAfter);
      }
      if (!round.finished) throw new Error(`Runde zu Ziel ${objective} ist nach dem Plan nicht fertig`);
      played.push({ id, stages });
    }
    return played;
  }, plan);
}

/**
 * Prüfungsdatum über die API der Seite setzen (null entfernt es).
 * @param {Page} page
 * @param {string | null} examDate
 */
async function putExamDate(page, examDate) {
  const status = await page.evaluate(async (value) => (await fetch('/api/my-modules/901/exam-date', {
    method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ examDate: value }),
  })).status, examDate);
  expect(status, `Datum ${examDate} speichern`).toBe(200);
}

/**
 * Verlegt die Antworten einer Runde auf einen anderen Tag (Zürich, mittags; Reihenfolge bleibt).
 * @param {string} roundId
 * @param {string} day JJJJ-MM-TT
 */
function moveRoundToDay(roundId, day) {
  const db = new DatabaseSync(DB_FILE);
  try {
    db.exec('PRAGMA busy_timeout = 5000');
    const result = db.prepare(`
      UPDATE answer SET answered_at = strftime('%Y-%m-%dT%H:%M:%fZ', ?, '+' || position || ' seconds') WHERE round_id = ?
    `).run(`${day}T10:00:00.000Z`, roundId);
    expect(Number(result.changes), 'verlegte Antworten').toBeGreaterThan(0);
  } finally {
    db.close();
  }
}

/** @param {Page} page */
const dashboardStats = (page) => page.getByRole('region', { name: 'Your progress' });
/** @param {Page} page */
const summaryStats = (page) => page.getByRole('region', { name: 'Summary' });
/** @param {Page} page */
const nextTestCard = (page) => dashboardStats(page).getByRole('listitem').filter({ hasText: 'Next test' });
/** @param {Page} page */
const readinessPanel = (page) => page.getByRole('region', { name: 'Test readiness' });
/**
 * Kennzahl in einer Liste von Kennzahlen, über ihre Beschriftung gefunden
 * @param {Locator} region
 * @param {string} label
 */
const stat = (region, label) => region.getByRole('listitem').filter({ has: region.page().locator('.stat-label', { hasText: label }) });

/**
 * Liest die Zahlen des Dashboards.
 * @param {Page} page
 */
async function readDashboard(page) {
  const region = dashboardStats(page);
  const objectives = page.getByRole('region', { name: 'Learning objectives' }).locator('.objective');
  return {
    overall: (await stat(region, 'Overall progress').locator('.stat-value').textContent())?.trim(),
    answered: (await stat(region, 'Questions answered').locator('.stat-value').textContent())?.trim(),
    topics: (await stat(region, 'Topics mastered').locator('.stat-value').textContent())?.trim(),
    readiness: /Test readiness (\d+)%/.exec((await nextTestCard(page).textContent()) ?? '')?.[1] ?? null,
    objectives: await objectives.evaluateAll((items) => items.map((item) => ({
      status: item.querySelector('.status-chip')?.textContent?.trim(),
      figures: item.querySelector('.objective-figures span:last-child')?.textContent?.trim(),
    }))),
  };
}

/**
 * Liest die Zahlen der Fortschrittsseite.
 * @param {Page} page
 */
async function readProgressPage(page) {
  const region = summaryStats(page);
  const mastery = page.getByRole('region', { name: 'Mastery by topic' });
  const note = (await mastery.locator('.panel-note').textContent()) ?? '';
  const objectives = mastery.locator('.objective');
  return {
    overall: /Overall progress (\d+)%/.exec(note)?.[1],
    topics: /· (\d+) of 3 topics mastered/.exec(note)?.[1],
    answered: (await stat(region, 'Questions answered').locator('.stat-value').textContent())?.trim(),
    accuracy: (await stat(region, 'Answered correctly').locator('.stat-value').textContent())?.trim(),
    correctNote: (await stat(region, 'Answered correctly').locator('.stat-note').textContent())?.trim(),
    readiness: (await stat(region, 'Test readiness').locator('.stat-value').textContent().catch(() => null))?.trim() ?? null,
    gauge: (await readinessPanel(page).locator('.gauge-value').textContent().catch(() => null))?.trim() ?? null,
    objectives: await objectives.evaluateAll((items) => items.map((item) => ({
      status: item.querySelector('.status-chip')?.textContent?.trim(),
      figures: item.querySelector('.objective-figures span:last-child')?.textContent?.trim(),
    }))),
  };
}

/**
 * Prüft Dashboard und Fortschrittsseite gegen die Handrechnung und gegeneinander.
 * @param {Page} page
 * @param {typeof EXPECTED_20} expected
 * @param {{ daysLeft: number, isoDate: string }} test
 * @param {'See progress' | "How it's calculated"} via Link vom Dashboard zur Fortschrittsseite
 */
async function expectSameNumbers(page, expected, test, via) {
  const dates = await shownDates(page, test.isoDate);
  await page.goto(MODULE_901);
  await expect(stat(dashboardStats(page), 'Overall progress')).toContainText(`${expected.overall}%`);
  const dashboard = await readDashboard(page);
  expect(dashboard).toEqual({
    overall: `${expected.overall}%`,
    answered: String(expected.answered),
    topics: `${expected.topics} of 3`,
    readiness: String(expected.readiness),
    objectives: expected.objectives,
  });
  const card = nextTestCard(page);
  await expect(card).toContainText(`in ${test.daysLeft} days`);
  await expect(card).toContainText(dates.long);
  // Unter der Zahl: worauf sie beruht und wo die Formel steht
  await expect(card).toContainText('Based on your last 20 answers.');
  await expect(card.getByRole('link', { name: "How it's calculated" })).toHaveAttribute('href', '/module/901/progress');

  await (via === 'See progress' ? page.getByRole('link', { name: 'See progress' }) : card.getByRole('link', { name: via })).click();
  await expect(page).toHaveURL(PROGRESS_901);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Progress');
  await expect(stat(summaryStats(page), 'Questions answered')).toContainText(String(expected.answered));
  const progress = await readProgressPage(page);
  expect(progress).toEqual({
    overall: String(expected.overall),
    topics: String(expected.topics),
    answered: String(expected.answered),
    accuracy: `${expected.accuracy}%`,
    correctNote: `${expected.correct} of ${expected.answered}`,
    readiness: `${expected.readiness}%`,
    gauge: `${expected.readiness}%`,
    objectives: expected.objectives,
  });
  // Dieselben Zahlen auf beiden Seiten
  expect(progress.overall).toBe(dashboard.overall?.replace('%', ''));
  expect(progress.answered).toBe(dashboard.answered);
  expect(`${progress.topics} of 3`).toBe(dashboard.topics);
  expect(progress.readiness).toBe(`${dashboard.readiness}%`);
  expect(progress.objectives).toEqual(dashboard.objectives);

  const panel = readinessPanel(page);
  await expect(panel).toContainText('Based on your last 20 answers.');
  await expect(panel.locator('.gauge-days')).toHaveText(`${test.daysLeft} days left`);
  await expect(panel).toContainText(`Test on ${dates.long}.`);
  const recentPercent = Math.floor((expected.recentCorrect * 100) / 20);
  await expect(panel.locator('.readiness-formula')).toHaveText(
    `Overall progress ${expected.overall}% × ${expected.recentCorrect} of your last 20 answers correct (${recentPercent}%) = ${expected.readiness}%, rounded down.`,
  );
}

test('Ohne Session: Fortschrittsseite erklärt das Anmelden, Dashboard ohne «See progress» und ohne Kennzahlen', async ({ page }) => {
  const errors = collectPageErrors(page);
  const response = await page.goto(PROGRESS_901);
  expect(response?.status(), 'eigene Route, kein Soft-404').toBe(200);
  const heading = page.getByRole('heading', { level: 1 });
  await expect(heading).toHaveText('Progress');
  await expect(page).toHaveTitle('Progress M901 · StudyMate');
  await expect(page.getByText(LEAD_901)).toBeVisible();
  await expect(page.getByText('Sign in or continue as a guest to practise and see your progress.')).toBeVisible();
  const main = page.getByRole('main');
  await expect(main.getByRole('link', { name: 'Sign in' })).toHaveAttribute('href', '/login');
  await expect(main.getByRole('link', { name: 'Back to module' }).last()).toHaveAttribute('href', '/module/901');
  await expect(summaryStats(page)).toHaveCount(0);
  await expect(page.getByText(/test readiness/i)).toHaveCount(0);

  await page.goto(MODULE_901);
  await expect(heading).toHaveText('M901 - Testmodul Serverdienste einrichten');
  await expect(page.getByRole('link', { name: 'Start practice' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'See progress' })).toHaveCount(0);
  await expect(dashboardStats(page)).toHaveCount(0);
  await expect(page.locator('.status-chip')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Remove date' })).toHaveCount(0);
  expect(errors, 'Konsolenfehler').toEqual([]);
});

test('Frischer Gast: leerer Zustand auf Dashboard und Fortschrittsseite, «See progress» führt hin', async ({ page }) => {
  const errors = collectPageErrors(page);
  await continueAsGuest(page);
  await page.goto(MODULE_901);
  const stats = dashboardStats(page);
  await expect(stat(stats, 'Overall progress').locator('.stat-value')).toHaveText('0%');
  await expect(stat(stats, 'Questions answered').locator('.stat-value')).toHaveText('0');
  await expect(stat(stats, 'Topics mastered').locator('.stat-value')).toHaveText('0 of 3');
  await expect(nextTestCard(page).getByRole('link', { name: 'Set your test date' })).toHaveAttribute('href', '#exam-date');
  await expect(page.locator('.status-chip')).toHaveText(['Not started', 'Not started', 'Not started']);
  await expect(page.getByRole('button', { name: 'Remove date' })).toBeHidden();

  const see = page.getByRole('link', { name: 'See progress' });
  await expect(see).toHaveAttribute('href', '/module/901/progress');
  await see.click();
  await expect(page).toHaveURL(PROGRESS_901);
  const heading = page.getByRole('heading', { level: 1 });
  await expect(heading).toHaveText('Progress');
  await expect(heading).toBeFocused();
  await expect(page).toHaveTitle('Progress M901 · StudyMate');
  await expect(page.getByText(LEAD_901)).toBeVisible();
  await expect(page.getByText("You haven't answered any questions in M901 yet.")).toBeVisible();

  const summary = summaryStats(page);
  await expect(stat(summary, 'Questions answered').locator('.stat-value')).toHaveText('0');
  // Ohne Antworten keine erfundene Trefferquote: Strich, für Screenreader in Worten
  await expect(stat(summary, 'Answered correctly')).toContainText('–');
  await expect(stat(summary, 'Answered correctly').locator('.visually-hidden')).toHaveText(': no answers yet');
  const streak = page.getByRole('group', { name: 'Learning streak' });
  await expect(streak.locator('.streak-title')).toHaveText('No streak yet');
  await expect(streak).toContainText('Answer a question today to light your first flame.');
  await expect(streak.locator('.streak-day')).toHaveCount(7);
  await expect(streak.locator('.is-lit')).toHaveCount(0);
  await expect(stat(summary, 'Test readiness').getByRole('link', { name: 'Set your test date' })).toHaveAttribute('href', '/module/901#exam-date');

  // Woche: Montag bis Sonntag, bis heute 0, danach leer; pro Tag ein Satz für Screenreader
  const today = zurichToday();
  const days = page.getByRole('region', { name: 'This week' }).getByRole('listitem');
  await expect(days).toHaveCount(7);
  const week = await days.evaluateAll((items) => items.map((item) => ({
    count: item.querySelector('.week-count')?.textContent ?? '',
    spoken: item.querySelector('.visually-hidden')?.textContent ?? '',
    future: item.classList.contains('is-future'),
    today: item.classList.contains('is-today'),
  })));
  const sinceMonday = (new Date(`${today}T00:00:00Z`).getUTCDay() + 6) % 7;
  week.forEach((entry, index) => {
    const isFuture = index > sinceMonday;
    expect(entry.future, `${WEEKDAYS[index]}: künftig`).toBe(isFuture);
    expect(entry.today, `${WEEKDAYS[index]}: heute`).toBe(index === sinceMonday);
    expect(entry.count, `${WEEKDAYS[index]}: Zahl`).toBe(isFuture ? '' : '0');
    expect(entry.spoken).toMatch(isFuture
      ? new RegExp(`^${WEEKDAYS[index]}, \\d{1,2} [A-Z][a-z]+: still to come$`)
      : new RegExp(`^${index === sinceMonday ? 'Today, ' : ''}${WEEKDAYS[index]}, \\d{1,2} [A-Z][a-z]+: 0 questions$`));
  });

  const panel = readinessPanel(page);
  await expect(panel.getByRole('link', { name: 'Set your test date' })).toHaveAttribute('href', '/module/901#exam-date');
  await expect(panel).toContainText("Test readiness appears once you've set the date of your next test and answered at least 20 questions in M901.");
  await expect(panel.locator('.gauge')).toHaveCount(0);

  const mastery = page.getByRole('region', { name: 'Mastery by topic' });
  await expect(mastery).toContainText('Overall progress 0% · 0 of 3 topics mastered.');
  await expect(mastery.locator('.status-chip')).toHaveText(['Not started', 'Not started', 'Not started']);
  await expect(mastery.locator('.objective-figures')).toHaveText([/0% · 0 of 4 questions mastered/, /0% · 0 of 4 questions mastered/, /0% · 0 of 4 questions mastered/]);
  for (const n of [1, 2, 3]) {
    await expect(mastery.getByRole('link', { name: `Practise objective ${n}` })).toHaveAttribute('href', `/module/901/practice?objective=${n}`);
  }
  await expect(mastery).toContainText("How it's counted: a question is mastered after two correct answers in different rounds.");
  await expect(page.getByText(/on track/i)).toHaveCount(0);
  expect(errors, 'Konsolenfehler').toEqual([]);
});

test('Nach gespielten Runden: Dashboard und Fortschrittsseite zeigen dieselben Zahlen wie die Handrechnung', async ({ page }) => {
  const errors = collectPageErrors(page);
  await continueAsGuest(page);
  const played = await playRounds(page, PLAN_20);
  expect(played.map((round) => round.stages), 'Stufen wie geplant').toEqual(STAGES_20);

  // Runde 1 auf gestern verlegen: zwei Tage in Folge, die Woche zeigt beide Tage
  const today = zurichToday();
  const yesterday = addDays(today, -1);
  moveRoundToDay(played[0].id, yesterday);

  const examDate = addDays(today, 12);
  await putExamDate(page, examDate);
  await expectSameNumbers(page, EXPECTED_20, { daysLeft: 12, isoDate: examDate }, 'See progress');

  // Tage in Folge und Woche
  const sinceMonday = (new Date(`${today}T00:00:00Z`).getUTCDay() + 6) % 7;
  const streak = page.getByRole('group', { name: 'Learning streak' });
  await expect(streak.locator('.streak-title')).toHaveText('2-day streak');
  await expect(streak).toContainText("You've practised today.");
  await expect(streak.locator('.streak-flame')).toHaveClass(/is-lit/);
  // Heute und gestern brennen; am Montag liegt gestern in der letzten Woche
  await expect(streak.locator('.streak-day.is-lit')).toHaveCount(sinceMonday === 0 ? 1 : 2);
  await expect(streak.locator('.streak-day.is-today')).toContainText('practised');
  const counts = page.getByRole('region', { name: 'This week' }).locator('.week-count');
  await expect(counts).toHaveText(WEEKDAYS.map((_, index) => {
    if (index > sinceMonday) return '';
    if (index === sinceMonday) return '16';
    // Montag: gestern liegt in der Vorwoche
    return index === sinceMonday - 1 ? '4' : '0';
  }));
  await expect(page.locator('.week-day.is-today .visually-hidden')).toHaveText(new RegExp(`^Today, ${WEEKDAYS[sinceMonday]}, \\d{1,2} [A-Z][a-z]+: 16 questions$`));

  // Noch eine Runde: Die Zahlen ändern sich auf beiden Seiten gleich, die ältesten 4 Antworten fallen aus den letzten 20
  const more = await playRounds(page, PLAN_R6);
  expect(more[0].stages.filter((stage) => stage === 2), 'R6: drei Fragen gemeistert').toHaveLength(3);
  await expectSameNumbers(page, EXPECTED_24, { daysLeft: 12, isoDate: examDate }, "How it's calculated");
  await expect(page.getByText(/on track/i)).toHaveCount(0);

  // Die Seite zeigt genau, was die API liefert
  const api = await page.evaluate(async () => (await (await fetch('/api/modules/901')).json()).progress);
  expect(api).toMatchObject({ answered: 24, correct: 22, accuracy: 91, overall: 83, topicsMastered: 1, streak: 2 });
  expect(api.readiness).toEqual({ state: 'ready', answered: 24, recentCorrect: 18, percent: 74 });
  expect(errors, 'Konsolenfehler').toEqual([]);
});

test('Test readiness nur mit Datum und ab 20 Antworten; nirgends «On track»', async ({ page }) => {
  const errors = collectPageErrors(page);
  await continueAsGuest(page);
  const today = zurichToday();
  const examDate = addDays(today, 12);
  const noOnTrack = async () => expect(page.getByText(/on track/i)).toHaveCount(0);

  // Datum, aber erst 16 Antworten
  await playRounds(page, PLAN_20.slice(0, 4));
  await putExamDate(page, examDate);
  await page.goto(MODULE_901);
  const card = nextTestCard(page);
  await expect(card).toContainText('in 12 days');
  await expect(card).toContainText('Test readiness after 20 answers (16 so far)');
  await expect(card.locator('.bar')).toHaveCount(0);
  await expect(card).not.toContainText('%');
  await expect(card).not.toContainText('Based on your last');
  await expect(card.getByRole('link', { name: "How it's calculated" })).toHaveCount(0);
  await noOnTrack();
  await page.goto(PROGRESS_901);
  await expect(stat(summaryStats(page), 'Test readiness')).toContainText('After 20 answers (16 so far)');
  await expect(stat(summaryStats(page), 'Test readiness')).not.toContainText('%');
  const panel = readinessPanel(page);
  await expect(panel).toContainText('Answer at least 20 questions in M901 to see your test readiness. You\'ve answered 16 so far.');
  await expect(panel.locator('.gauge-days')).toHaveText('12 days left');
  await expect(panel.locator('.gauge')).toHaveCount(0);
  await expect(panel.locator('.readiness-formula')).toHaveCount(0);
  await noOnTrack();

  // 20 Antworten und Datum: jetzt erscheint sie (58 × 18 / 20 = 52)
  await playRounds(page, PLAN_20.slice(4));
  await page.reload();
  await expect(panel.locator('.gauge-value')).toHaveText('52%');
  await expect(stat(summaryStats(page), 'Test readiness').locator('.stat-value')).toHaveText('52%');
  await noOnTrack();

  // 20 Antworten, aber ohne Datum: keine Test readiness
  await putExamDate(page, null);
  await page.reload();
  await expect(stat(summaryStats(page), 'Test readiness').getByRole('link', { name: 'Set your test date' })).toBeVisible();
  // Die 20 Antworten sind schon da: Der Satz nennt nur noch das Datum
  await expect(panel).toContainText("Test readiness appears once you've set the date of your next test.");
  await expect(panel).not.toContainText('answered at least 20 questions');
  await expect(panel.locator('.gauge')).toHaveCount(0);
  await expect(summaryStats(page)).not.toContainText('52%');
  await page.goto(MODULE_901);
  await expect(nextTestCard(page).getByRole('link', { name: 'Set your test date' })).toBeVisible();
  await expect(nextTestCard(page)).not.toContainText('Test readiness');
  await noOnTrack();

  // 20 Antworten, Datum vorbei: keine Test readiness, Link zum nächsten Datum
  await putExamDate(page, addDays(today, -3));
  await page.reload();
  await expect(nextTestCard(page).getByRole('link', { name: 'Your test date has passed – set the next one' })).toBeVisible();
  await expect(nextTestCard(page)).not.toContainText('Test readiness');
  await page.goto(PROGRESS_901);
  await expect(stat(summaryStats(page), 'Test readiness').getByRole('link', { name: 'Your test date has passed – set the next one' })).toBeVisible();
  await expect(panel.locator('.gauge')).toHaveCount(0);
  await expect(page.getByText('52%')).toHaveCount(0);
  await noOnTrack();
  expect(errors, 'Konsolenfehler').toEqual([]);
});

test('Prüfungsdatum: setzen, ändern, entfernen und vergangen; die Kennzahlen folgen ohne Neuladen', async ({ page }) => {
  const errors = collectPageErrors(page);
  await continueAsGuest(page);
  await playRounds(page, PLAN_20.slice(0, 1));
  const today = zurichToday();

  // «Set your test date» auf der Fortschrittsseite → Dashboard, Fokus im Datumsfeld
  await page.goto(PROGRESS_901);
  await readinessPanel(page).getByRole('link', { name: 'Set your test date' }).click();
  const dateInput = page.getByLabel('Date of your next test in M901');
  await expect(dateInput).toBeFocused();
  // Die Sprungmarke gilt nur einmal und verschwindet danach aus der Adresse
  await expect(page).toHaveURL(MODULE_901);

  // Kein Neuladen: Ein Merker im Fenster bleibt stehen
  await page.evaluate(() => { /** @type {any} */ (window).sameDocument = true; });
  const nextTest = page.getByRole('region', { name: 'Next test' });
  const save = nextTest.getByRole('button', { name: 'Save date' });
  const remove = nextTest.getByRole('button', { name: 'Remove date' });
  const status = nextTest.getByRole('status');
  const card = nextTestCard(page);
  await expect(remove).toBeHidden();

  // Setzen
  const in12 = addDays(today, 12);
  const dates12 = await shownDates(page, in12);
  await dateInput.fill(in12);
  await save.click();
  await expect(status).toHaveText(`Saved: test on ${dates12.short}.`);
  await expect(card.locator('.stat-value')).toHaveText('in 12 days');
  await expect(card).toContainText(dates12.long);
  await expect(card).toContainText('Test readiness after 20 answers (4 so far)');
  await expect(card.getByRole('link')).toHaveCount(0);
  await expect(remove).toBeVisible();

  // Ändern
  const tomorrow = addDays(today, 1);
  await dateInput.fill(tomorrow);
  await save.click();
  await expect(status).toHaveText(`Saved: test on ${(await shownDates(page, tomorrow)).short}.`);
  await expect(card.locator('.stat-value')).toHaveText('tomorrow');
  const in30 = addDays(today, 30);
  await dateInput.fill(in30);
  await save.click();
  await expect(card.locator('.stat-value')).toHaveText('in 30 days');
  await expect(card).toContainText((await shownDates(page, in30)).long);

  // Entfernen: Fokus bleibt im Feld, Karte zeigt wieder den Link
  await remove.click();
  await expect(status).toHaveText('Test date removed.');
  await expect(dateInput).toHaveValue('');
  await expect(dateInput).toBeFocused();
  await expect(remove).toBeHidden();
  await expect(card.getByRole('link', { name: 'Set your test date' })).toBeVisible();
  await expect(card.locator('.stat-value')).toHaveCount(0);

  // «Set your test date» in den Kennzahlen: Fokus ins Feld, auf derselben Seite
  await page.getByRole('heading', { level: 1 }).focus();
  await card.getByRole('link', { name: 'Set your test date' }).click();
  await expect(dateInput).toBeFocused();

  // Vergangenes Datum (erlaubt bis ein Jahr zurück): «has passed»
  const lastWeek = addDays(today, -7);
  await dateInput.fill(lastWeek);
  await save.click();
  await expect(status).toHaveText(`Saved: test on ${(await shownDates(page, lastWeek)).short}.`);
  const passed = card.getByRole('link', { name: 'Your test date has passed – set the next one' });
  await expect(passed).toBeVisible();
  await expect(card).not.toContainText('Test readiness');
  await page.getByRole('heading', { level: 1 }).focus();
  await passed.click();
  await expect(dateInput).toBeFocused();
  expect(await page.evaluate(() => /** @type {any} */ (window).sameDocument), 'ohne Neuladen').toBe(true);

  // Untere Grenze: genau das min des Felds geht noch
  const min = await dateInput.getAttribute('min');
  expect(min).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  await dateInput.fill(String(min));
  await save.click();
  await expect(status).toHaveText(`Saved: test on ${(await shownDates(page, String(min))).short}.`);
  await expect(passed).toBeVisible();

  // Fortschrittsseite: «has passed» mit dem letzten Datum, Link zurück ins Datumsfeld
  await page.goto(PROGRESS_901);
  const panel = readinessPanel(page);
  await expect(panel).toContainText(`Your last test date was ${(await shownDates(page, String(min))).long}.`);
  await expect(stat(summaryStats(page), 'Test readiness').getByRole('link', { name: 'Your test date has passed – set the next one' }))
    .toHaveAttribute('href', '/module/901#exam-date');
  await panel.getByRole('link', { name: 'Your test date has passed – set the next one' }).click();
  await expect(dateInput).toBeFocused();
  await expect(page).toHaveURL(MODULE_901);
  await expect(dateInput).toHaveValue(String(min));

  // Direkt geöffnet: /module/901#exam-date setzt den Fokus einmal ins Feld, dann ist die Sprungmarke weg
  await page.goto(STUDYMATE_TEST_URL);
  await page.goto(`${MODULE_901}#exam-date`);
  await expect(dateInput).toBeFocused();
  await expect(page).toHaveURL(MODULE_901);
  // Neu laden (ohne Sprungmarke): Der Fokus bleibt nicht mehr im Feld hängen
  await page.reload();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('M901 - Testmodul Serverdienste einrichten');
  await expect(dateInput).toBeVisible();
  await expect(dateInput).not.toBeFocused();
  expect(errors, 'Konsolenfehler').toEqual([]);
});

test('Prüfungsdatum: «Remove date» während einer Speicherung tut nichts, das neue Datum bleibt', async ({ page }) => {
  const errors = collectPageErrors(page);
  await continueAsGuest(page);
  const today = zurichToday();
  await putExamDate(page, addDays(today, 12));
  await page.goto(MODULE_901);
  const nextTest = page.getByRole('region', { name: 'Next test' });
  const dateInput = nextTest.getByLabel('Date of your next test in M901');
  const remove = nextTest.getByRole('button', { name: 'Remove date' });
  await expect(remove).toBeVisible();

  // Speichern hängt, bis der Test es freigibt
  /** @type {() => void} */
  let release = () => {};
  const gate = new Promise((resolve) => {
    release = () => resolve(undefined);
  });
  /** @type {Array<string | null>} */
  const puts = [];
  await page.route('**/api/my-modules/901/exam-date', async (route) => {
    puts.push(route.request().postDataJSON()?.examDate ?? null);
    await gate;
    await route.continue().catch(() => {});
  });
  const in30 = addDays(today, 30);
  await dateInput.fill(in30);
  await nextTest.getByRole('button', { name: 'Save date' }).click();
  await expect.poll(() => puts.length).toBe(1);
  await remove.click();
  // Das Feld behält das neue Datum, es geht keine zweite Anfrage hinaus
  await expect(dateInput).toHaveValue(in30);
  release();
  await expect(nextTest.getByRole('status')).toHaveText(`Saved: test on ${(await shownDates(page, in30)).short}.`);
  await expect(nextTestCard(page).locator('.stat-value')).toHaveText('in 30 days');
  expect(puts, 'nur das Speichern, kein Entfernen').toEqual([in30]);
  await page.unroute('**/api/my-modules/901/exam-date');

  // Danach entfernt «Remove date» wie gewohnt
  await remove.click();
  await expect(nextTest.getByRole('status')).toHaveText('Test date removed.');
  await expect(nextTestCard(page).getByRole('link', { name: 'Set your test date' })).toBeVisible();
  expect(errors, 'Konsolenfehler').toEqual([]);
});

test('Prüfungsdatum: zwei schnelle Speicherungen – eine verspätete alte Antwort überschreibt die Kennzahlen nicht', async ({ page }) => {
  const errors = collectPageErrors(page);
  await continueAsGuest(page);
  const today = zurichToday();
  await page.goto(MODULE_901);
  const nextTest = page.getByRole('region', { name: 'Next test' });
  const dateInput = nextTest.getByLabel('Date of your next test in M901');
  const save = nextTest.getByRole('button', { name: 'Save date' });
  const status = nextTest.getByRole('status');
  const card = nextTestCard(page);
  await expect(card.getByRole('link', { name: 'Set your test date' })).toBeVisible();

  // Die erste Aktualisierung der Kennzahlen holt den Stand sofort (Datum A), liefert ihn aber erst
  // aus, wenn der Test es freigibt (nach Datum B)
  /** @type {() => void} */
  let release = () => {};
  const gate = new Promise((resolve) => {
    release = () => resolve(undefined);
  });
  let refreshes = 0;
  let staleDelivered = false;
  await page.route('**/api/modules/901', async (route) => {
    if (refreshes++ > 0) return route.continue();
    const response = await route.fetch();
    await gate;
    await route.fulfill({ response });
    staleDelivered = true;
  });

  const dateA = addDays(today, 12);
  await dateInput.fill(dateA);
  await save.click();
  await expect(status).toHaveText(`Saved: test on ${(await shownDates(page, dateA)).short}.`);
  await expect.poll(() => refreshes).toBe(1);

  const dateB = addDays(today, 30);
  await dateInput.fill(dateB);
  await save.click();
  await expect(status).toHaveText(`Saved: test on ${(await shownDates(page, dateB)).short}.`);
  await expect(card.locator('.stat-value')).toHaveText('in 30 days');

  release();
  await expect.poll(() => staleDelivered).toBe(true);
  // Zeit für Auswerten und Zeichnen der verspäteten Antwort
  await page.waitForTimeout(500);
  await expect(card.locator('.stat-value')).toHaveText('in 30 days');
  await expect(card).toContainText((await shownDates(page, dateB)).long);
  await expect(card).not.toContainText('in 12 days');
  expect(errors, 'Konsolenfehler').toEqual([]);
});

const NOT_READY = [
  { number: '902', text: "M902 is part of the GBC pilot, but its official description hasn't been prepared in StudyMate yet." },
  { number: '903', text: "M903 isn't part of the GBC pilot yet." },
  { number: '999', text: "M999 isn't on StudyMate's module list. Check the number and try again." },
];
for (const target of NOT_READY) {
  test(`Fortschrittsseite M${target.number}: derselbe Hinweis wie auf dem Dashboard, Weg zurück`, async ({ page }) => {
    const errors = collectPageErrors(page);
    await continueAsGuest(page);
    const response = await page.goto(`${STUDYMATE_TEST_URL}/module/${target.number}/progress`);
    expect(response?.status()).toBe(200);
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Progress');
    await expect(page.locator('h1')).toHaveCount(1);
    const main = page.getByRole('main');
    await expect(main.getByText(target.text)).toBeVisible();
    await expect(main.getByText(/There's no progress to show/)).toHaveCount(0);
    await expect(summaryStats(page)).toHaveCount(0);
    if (target.number === '902') expect(await axeViolations(page), 'axe').toEqual([]);
    // Dashboard sagt dasselbe
    await page.goto(`${STUDYMATE_TEST_URL}/module/${target.number}`);
    await expect(page.getByText(target.text)).toBeVisible();
    await page.goBack();
    await main.getByRole('link', { name: 'Back to module' }).last().click();
    await expect(page).toHaveURL(`${STUDYMATE_TEST_URL}/module/${target.number}`);
    await expect(page.getByRole('heading', { level: 1 })).toBeFocused();
    expect(errors, 'Konsolenfehler').toEqual([]);
  });
}

test.describe('Nur Tastatur', () => {
  // Feste Reihenfolge der Datumsteile (Monat/Tag/Jahr) zum Tippen
  test.use({ locale: 'en-US' });

  test('Datum über «Set your test date» setzen, speichern und entfernen, ohne Maus', async ({ page }, testInfo) => {
    const errors = collectPageErrors(page);
    await continueAsGuest(page);
    await page.goto(PROGRESS_901);
    await expect(summaryStats(page)).toBeVisible();

    /**
     * Tab (oder Shift+Tab), bis das Element den Fokus hat
     * @param {Locator} target
     * @param {string} key
     */
    const tabTo = async (target, key = 'Tab') => {
      for (let i = 0; i < 40; i++) {
        if (await target.evaluate((el) => el === document.activeElement)) return;
        await page.keyboard.press(key);
      }
      await expect(target).toBeFocused();
    };

    await tabTo(stat(summaryStats(page), 'Test readiness').getByRole('link', { name: 'Set your test date' }));
    await page.keyboard.press('Enter');
    const dateInput = page.getByLabel('Date of your next test in M901');
    await expect(dateInput).toBeFocused();
    await expect(page).toHaveURL(MODULE_901);

    const examDate = addDays(zurichToday(), 12);
    if (testInfo.project.name === 'desktop') {
      const [year, month, day] = examDate.split('-');
      await page.keyboard.type(`${month}${day}${year}`);
    } else {
      // Auf dem Handy hat das Feld keine Segmente zum Tippen, man wählt das Datum als Ganzes
      // (wie in module.spec.js); alles andere bleibt Tastatur
      await dateInput.fill(examDate);
    }
    await expect(dateInput).toHaveValue(examDate);

    const nextTest = page.getByRole('region', { name: 'Next test' });
    const save = nextTest.getByRole('button', { name: 'Save date' });
    await tabTo(save);
    await page.keyboard.press('Enter');
    await expect(nextTest.getByRole('status')).toHaveText(`Saved: test on ${(await shownDates(page, examDate)).short}.`);
    await expect(nextTestCard(page).locator('.stat-value')).toHaveText('in 12 days');

    const remove = nextTest.getByRole('button', { name: 'Remove date' });
    await page.keyboard.press('Tab');
    await expect(remove).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(nextTest.getByRole('status')).toHaveText('Test date removed.');
    await expect(dateInput).toBeFocused();
    const link = nextTestCard(page).getByRole('link', { name: 'Set your test date' });
    await expect(link).toBeVisible();

    // Zurück zum Link in den Kennzahlen und mit Enter wieder ins Feld
    await tabTo(link, 'Shift+Tab');
    await page.keyboard.press('Enter');
    await expect(dateInput).toBeFocused();
    expect(errors, 'Konsolenfehler').toEqual([]);
  });
});

test('Rundenende: «See my progress» führt zur Fortschrittsseite mit den Zahlen der Runde', async ({ page }) => {
  const errors = collectPageErrors(page);
  await continueAsGuest(page);
  await page.goto(`${MODULE_901}/practice?objective=2`);
  const counter = page.locator('.practice-counter');
  await expect(counter).toHaveText('Question 1 of 4');
  for (let i = 0; i < 4; i++) {
    await page.getByRole('button', { name: /Richtige Antwort/ }).click();
    await expect(page.locator('.feedback-title')).toHaveText('Correct.');
    await page.getByRole('button', { name: i < 3 ? 'Next question' : 'See results' }).click();
  }
  const summary = page.getByRole('region', { name: 'Round complete' });
  await expect(summary).toContainText('You got 4 of 4 answers right.');
  const link = summary.getByRole('link', { name: 'See my progress' });
  await expect(link).toHaveAttribute('href', '/module/901/progress');
  await link.click();
  await expect(page).toHaveURL(PROGRESS_901);
  const heading = page.getByRole('heading', { level: 1 });
  await expect(heading).toHaveText('Progress');
  await expect(heading).toBeFocused();
  const stats = summaryStats(page);
  await expect(stat(stats, 'Questions answered').locator('.stat-value')).toHaveText('4');
  await expect(stat(stats, 'Answered correctly').locator('.stat-value')).toHaveText('100%');
  await expect(page.locator('.streak-title')).toHaveText('1-day streak');
  const mastery = page.getByRole('region', { name: 'Mastery by topic' });
  await expect(mastery.locator('.status-chip')).toHaveText(['Not started', 'In progress', 'Not started']);
  await expect(page.getByText("You haven't answered any questions")).toHaveCount(0);
  expect(errors, 'Konsolenfehler').toEqual([]);
});

for (const scheme of /** @type {const} */ (['light', 'dark'])) {
  test(`Layout und Zugänglichkeit (${scheme}): ohne Session, leer, Dashboard mit Kennzahlen, voller Fortschritt`, async ({ page }, testInfo) => {
    test.setTimeout(180_000);
    const errors = collectPageErrors(page);
    await page.emulateMedia({ colorScheme: scheme });
    const project = testInfo.project.name;
    // Alle Breiten nur in Hell (die Farben ändern keine Masse); in Dunkel die Ränder
    const widths = scheme === 'light' ? widthsFor(project) : [project === 'phone' ? 320 : 1920];
    /** @param {string} name */
    const check = async (name) => {
      await settle(page);
      await page.screenshot({ path: screenshotPath('progress', `${project}-${scheme}-${name}.png`), fullPage: true });
      await expect(page.locator('h1'), `${name}: genau eine h1`).toHaveCount(1);
      expect(await widthsWithOverflow(page, widths), `${name}: Scrollleiste`).toEqual([]);
      expect(await smallTapTargets(page), `${name}: Tippziele unter 44 × 44 px`).toEqual([]);
      expect(await axeViolations(page), `${name}: axe`).toEqual([]);
      expect(await overlappingElements(page), `${name}: Überlappungen`).toEqual([]);
      expect(await unlabeledFields(page), `${name}: Felder ohne Beschriftung`).toEqual([]);
      const tab = await tabThrough(page, 40);
      expect(tab.stops, `${name}: Tab erreicht Bedienelemente`).toBeGreaterThan(1);
      expect(tab.invisible, `${name}: Fokus ohne sichtbaren Rahmen`).toEqual([]);
      expect(tab.obscured, `${name}: Fokus unter der Kopfzeile`).toEqual([]);
    };

    await page.goto(PROGRESS_901);
    await expect(page.getByText('Sign in or continue as a guest to practise and see your progress.')).toBeVisible();
    await check('no-session');

    await continueAsGuest(page);
    await page.goto(PROGRESS_901);
    await expect(page.getByText("You haven't answered any questions in M901 yet.")).toBeVisible();
    await check('empty');

    await page.goto(MODULE_901);
    await expect(dashboardStats(page)).toBeVisible();
    await check('dashboard-empty');

    await playRounds(page, PLAN_20);
    await putExamDate(page, addDays(zurichToday(), 12));
    await page.goto(MODULE_901);
    await expect(nextTestCard(page)).toContainText('Test readiness 52%');
    await expect(page.getByRole('button', { name: 'Remove date' })).toBeVisible();
    await check('dashboard-stats');

    await page.goto(PROGRESS_901);
    await expect(readinessPanel(page).locator('.gauge-value')).toHaveText('52%');
    await check('full');

    // Datum vorbei: anderer Zustand der Karte und des Panels
    await putExamDate(page, addDays(zurichToday(), -7));
    await page.reload();
    await expect(readinessPanel(page).getByRole('link', { name: 'Your test date has passed – set the next one' })).toBeVisible();
    await check('passed');
    expect(errors, 'Konsolenfehler').toEqual([]);
  });
}

test.describe('Textabstände nach WCAG 1.4.12', () => {
  test.use({ bypassCSP: true });

  test('Fortschrittsseite und Kennzahlen bleiben mit grösseren Abständen lesbar, ohne Scrollleiste', async ({ page }) => {
    await continueAsGuest(page);
    await playRounds(page, PLAN_20);
    await putExamDate(page, addDays(zurichToday(), 12));
    for (const url of [PROGRESS_901, MODULE_901]) {
      await page.goto(url);
      await expect(page.getByRole('region', { name: url === MODULE_901 ? 'Your progress' : 'Summary' })).toBeVisible();
      await page.addStyleTag({ content: WCAG_TEXT_SPACING });
      expect(await widthsWithOverflow(page, [320, 375, 768, 1280]), `${url}: Scrollleiste`).toEqual([]);
      expect(await overlappingElements(page), `${url}: Überlappungen`).toEqual([]);
    }
  });
});
