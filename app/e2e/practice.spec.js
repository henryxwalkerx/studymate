// Üben im Browser: Einstiege im Dashboard, ganze Runde mit Auswertung, «Again» und «I don't know»,
// nur Tastatur, Neuladen, zwei Tabs, Antwort ohne Netz, alles gemeistert und Auffrischung, leere
// Zustände, Layout und Zugänglichkeit in Hell und Dunkel.
// Daten: 12 erfundene Fragen zu 901 (je 4 pro Handlungsziel, Tipp bei ungeraden Nummern, die
// richtige Option heisst «Richtige Antwort N»), 904 vorbereitet, aber ohne Fragen.
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { expect, test } from '@playwright/test';
import { STUDYMATE_TEST_URL } from '../playwright.config.js';
import {
  WCAG_TEXT_SPACING, axeViolations, collectPageErrors, overlappingElements, screenshotPath, settle, smallTapTargets,
  tabThrough, widthsFor, widthsWithOverflow,
} from './layout-checks.js';

const PRACTICE_901 = `${STUDYMATE_TEST_URL}/module/901/practice`;
const ANSWERS = '**/api/practice/rounds/*/answers';
/** Datenbank des Test-Servers (tools/serve-studymate-test.js) */
const DB_FILE = path.resolve(import.meta.dirname, '..', 'test-results', 'e2e', 'studymate.db');
const DAY = 24 * 60 * 60_000;

/** @typedef {import('@playwright/test').Page} Page */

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

/** @param {Page} page */
const questionHeading = (page) => page.locator('.question-title');
/** @param {Page} page */
const counter = (page) => page.locator('.practice-counter');
/** @param {Page} page */
const rightOption = (page) => page.getByRole('button', { name: /Richtige Antwort/ });
/** @param {Page} page */
const wrongOption = (page) => page.getByRole('button', { name: /Falsche Antwort/ }).first();

/**
 * Nummer der Testfrage, die gerade gezeigt wird
 * @param {Page} page
 */
async function shownQuestion(page) {
  const text = await questionHeading(page).textContent();
  return Number(/Testfrage (\d+)/.exec(text ?? '')?.[1]);
}

/**
 * Wählt eine Option und prüft; wartet auf die Auswertung.
 * @param {Page} page
 * @param {boolean} right
 */
async function answer(page, right) {
  await (right ? rightOption(page) : wrongOption(page)).click();
  await page.getByRole('button', { name: 'Check answer' }).click();
  await expect(page.locator('.feedback-title')).toHaveText(right ? 'Correct.' : 'Not quite - here is why.');
}

/**
 * Stand der offenen Runde über die API (im Browser, also mit der Session der Seite)
 * @param {Page} page
 * @returns {Promise<{ id: string, answered: number, correct: number } | null>}
 */
const openRound = (page) => page.evaluate(async () => (await (await fetch('/api/practice/rounds?module=901')).json()).round);

/** @param {Page} page */
const startRequests = (page) => {
  /** @type {string[]} */
  const posts = [];
  page.on('request', (request) => {
    if (request.method() === 'POST' && request.url().endsWith('/api/practice/rounds')) posts.push(request.url());
  });
  return posts;
};

test('Dashboard: «Start practice» und «Practise» pro Handlungsziel; ohne Session erst Gast, dann die Frage', async ({ page }) => {
  const errors = collectPageErrors(page);
  await page.goto(`${STUDYMATE_TEST_URL}/module/901`);
  await expect(page.getByRole('link', { name: 'Start practice' })).toHaveAttribute('href', '/module/901/practice');
  for (const n of [1, 2, 3]) {
    await expect(page.getByRole('link', { name: `Practise objective ${n}` })).toHaveAttribute('href', `/module/901/practice?objective=${n}`);
  }

  await page.getByRole('link', { name: 'Practise objective 2' }).click();
  await expect(page).toHaveURL(`${PRACTICE_901}?objective=2`);
  const title = page.getByRole('heading', { level: 1 });
  await expect(title).toHaveText('Practice M901 · Objective 2');
  await expect(title).toBeFocused();
  await expect(page).toHaveTitle('Practice M901 · StudyMate');
  // Ohne Session gibt es nichts zu speichern: Erklärung statt Frage
  await expect(page.getByText('StudyMate saves your answers, so questions you miss come back later.', { exact: false })).toBeVisible();
  await expect(questionHeading(page)).toHaveCount(0);
  await expect(page.getByRole('link', { name: 'Sign in' }).last()).toHaveAttribute('href', '/login');

  await page.getByRole('button', { name: 'Continue as a guest' }).click();
  await expect(page.locator('#notice-status')).toHaveText("You're using StudyMate as a guest.");
  await expect(questionHeading(page)).toBeFocused();
  await expect(page.locator('.chip-objective')).toHaveText('Objective 2');
  await expect(counter(page)).toHaveText('Question 1 of 4');
  expect(errors, 'Konsolenfehler').toEqual([]);
});

test('Ganze Runde: falsch mit Wiederholung, «I don\'t know», Tipp, richtig, «Again», Rundenende, nochmals', async ({ page }) => {
  const errors = collectPageErrors(page);
  await continueAsGuest(page);
  await page.goto(`${PRACTICE_901}?objective=1`);
  await expect(counter(page)).toHaveText('Question 1 of 4');
  await expect(page.locator('.practice-progress')).toBeVisible();
  const card = page.getByRole('region', { name: /^Question 1 of 4: Testfrage \d+/ });
  await expect(card.getByText('Objective 1', { exact: true })).toBeVisible();
  await expect(card.getByText('from the module')).toBeVisible();
  await expect(card.getByText('Development test question – not reviewed')).toBeVisible();
  await expect(card.locator('.answer-option')).toHaveCount(4);

  // 1: ohne Wahl prüfen → Hinweis; falsch → Erklärung, richtige Antwort in Worten, kommt wieder
  const first = await shownQuestion(page);
  await page.getByRole('button', { name: 'Check answer' }).click();
  await expect(page.getByText('Choose an answer first.')).toBeVisible();
  const wrong = wrongOption(page);
  await wrong.click();
  await expect(wrong).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByText('Choose an answer first.')).toHaveCount(0);
  // Gewählt ist nicht nur eine andere Farbe: dickerer Rahmen und fette Schrift
  await expect(wrong).toHaveCSS('border-top-width', '3px');
  await expect(wrong.locator('.answer-text')).toHaveCSS('font-weight', '800');
  await expect(rightOption(page)).toHaveCSS('border-top-width', '2px');
  await page.getByRole('button', { name: 'Check answer' }).click();
  await expect(page.locator('.feedback-title')).toHaveText('Not quite - here is why.');
  await expect(page.getByText(`Erklärung zu Testfrage ${first}.`)).toBeVisible();
  await expect(page.getByText(/^Learning objective 1: Erstes Testziel/)).toBeVisible();
  await expect(page.getByText('This question comes back at the end of the round.')).toBeVisible();
  await expect(page.getByRole('button', { name: /your answer, incorrect$/ })).toHaveCount(1);
  await expect(page.getByRole('button', { name: new RegExp(`Richtige Antwort ${first}\\s*, correct answer$`) })).toHaveCount(1);
  await expect(page.locator('.feedback-box .visually-hidden')).toHaveText(new RegExp(`^The right answer is [A-D], Richtige Antwort ${first}\\.$`));
  // Falsch ist nie nur Farbe: Kreuz bei der eigenen, Haken bei der richtigen Option
  await expect(page.locator('.answer-option.is-wrong svg')).toHaveCount(1);
  await expect(page.locator('.answer-option.is-right svg')).toHaveCount(1);
  await expect(counter(page)).toHaveText('Question 1 of 5');
  const next = page.getByRole('button', { name: 'Next question' });
  await expect(next).toBeFocused();
  await next.click();

  // 2: «I don't know» zählt als falsch und zeigt die Lösung
  await expect(questionHeading(page)).toBeFocused();
  await expect(counter(page)).toHaveText('Question 2 of 5');
  const second = await shownQuestion(page);
  await page.getByRole('button', { name: "I don't know" }).click();
  await expect(page.locator('.feedback-title')).toHaveText('Here is the answer.');
  await expect(page.getByRole('button', { name: /your answer/ })).toHaveCount(0);
  await expect(page.getByRole('button', { name: new RegExp(`Richtige Antwort ${second}\\s*, correct answer$`) })).toHaveCount(1);
  await expect(page.getByText('This question comes back at the end of the round.')).toBeVisible();
  await expect(counter(page)).toHaveText('Question 2 of 6');

  // 3 und 4: richtig; wo es einen Tipp gibt, lässt er sich auf- und zuklappen
  for (let i = 0; i < 2; i++) {
    await next.click();
    const n = await shownQuestion(page);
    const hint = page.getByRole('button', { name: 'Hint' });
    if (n % 2 === 1) {
      await expect(hint).toHaveAttribute('aria-expanded', 'false');
      await hint.click();
      await expect(hint).toHaveAttribute('aria-expanded', 'true');
      await expect(page.getByText(`Tipp zu Testfrage ${n}.`)).toBeVisible();
      await hint.click();
      await expect(page.getByText(`Tipp zu Testfrage ${n}.`)).toHaveCount(0);
    } else {
      await expect(hint).toHaveCount(0);
    }
    await answer(page, true);
    await expect(page.getByRole('button', { name: /your answer, correct$/ })).toHaveCount(1);
  }

  // Wiederholungen am Ende, in der Reihenfolge der Fehler, mit «Again»
  for (const expected of [first, second]) {
    await next.click();
    expect(await shownQuestion(page)).toBe(expected);
    await expect(page.locator('.chip-again')).toHaveText('Again');
    // Wer auf die Überschrift springt, hört die Hinweise mit
    await expect(questionHeading(page)).toBeFocused();
    await expect(questionHeading(page)).toHaveAccessibleDescription(/Objective 1.*from the module.*Again.*Development test question – not reviewed/);
    await answer(page, true);
  }
  const results = page.getByRole('button', { name: 'See results' });
  await expect(results).toBeFocused();
  await results.click();
  const summary = page.getByRole('region', { name: 'Round complete' });
  await expect(summary.getByRole('heading')).toBeFocused();
  await expect(summary).toContainText('You got 4 of 6 answers right.');
  await expect(counter(page)).toBeHidden();
  await expect(page.locator('.practice-progress')).toBeHidden();

  await summary.getByRole('button', { name: 'Practise again' }).click();
  await expect(counter(page)).toHaveText(/^Question 1 of \d+$/);
  await expect(questionHeading(page)).toBeFocused();
  expect(errors, 'Konsolenfehler').toEqual([]);
});

test('Nur Tastatur: A–D und 1–4 wählen, Enter prüft, Fokus auf «Next question», dann auf der neuen Frage', async ({ page }) => {
  await continueAsGuest(page);
  await page.goto(`${PRACTICE_901}?objective=2`);
  const options = page.locator('.answer-option');
  await expect(options).toHaveCount(4);
  for (let i = 0; i < 20; i++) {
    if (await options.first().evaluate((el) => el === document.activeElement)) break;
    await page.keyboard.press('Tab');
  }
  await expect(options.first()).toBeFocused();

  await page.keyboard.press('c');
  await expect(options.nth(2)).toHaveAttribute('aria-pressed', 'true');
  await expect(options.nth(2)).toBeFocused();
  await page.keyboard.press('2');
  await expect(options.nth(1)).toHaveAttribute('aria-pressed', 'true');
  await expect(options.nth(2)).toHaveAttribute('aria-pressed', 'false');
  await expect(options.nth(1)).toBeFocused();

  const right = await options.evaluateAll((els) => els.findIndex((el) => el.textContent?.includes('Richtige Antwort')));
  await page.keyboard.press('ABCD'[right]);
  await page.keyboard.press('Enter');
  await expect(page.locator('.feedback-title')).toHaveText('Correct.');
  const next = page.getByRole('button', { name: 'Next question' });
  await expect(next).toBeFocused();
  // Nach der Auswertung ändern Tasten nichts mehr
  await page.keyboard.press(right === 0 ? 'b' : 'a');
  await expect(options.nth(right)).toHaveAttribute('aria-pressed', 'true');

  await page.keyboard.press('Enter');
  await expect(counter(page)).toHaveText('Question 2 of 4');
  await expect(questionHeading(page)).toBeFocused();
  // Ausserhalb der Optionen wählen einzelne Tasten nichts (z. B. von der Spracheingabe getippt)
  await page.keyboard.press('c');
  await page.keyboard.press('2');
  await expect(page.locator('.answer-option[aria-pressed="true"]')).toHaveCount(0);
  await expect(questionHeading(page)).toBeFocused();
  // Enter auf einer noch nicht gewählten Option wählt sie, das zweite Enter prüft
  await page.keyboard.press('Tab');
  await expect(options.first()).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(options.first()).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('.feedback-title')).toHaveCount(0);
  await page.keyboard.press('Enter');
  await expect(page.locator('.feedback-title')).toHaveText(/^(Correct\.|Not quite - here is why\.)$/);
});

test('Neuladen und «Exit» mitten in der Runde: dieselbe Frage, Stand bleibt, Hinweis aufs Weitermachen', async ({ page }) => {
  await continueAsGuest(page);
  await page.goto(PRACTICE_901);
  await expect(counter(page)).toHaveText('Question 1 of 10');
  for (let i = 0; i < 2; i++) {
    await answer(page, true);
    await page.getByRole('button', { name: 'Next question' }).click();
  }
  await expect(counter(page)).toHaveText('Question 3 of 10');
  const third = await shownQuestion(page);

  await page.reload();
  await expect(counter(page)).toHaveText('Question 3 of 10');
  expect(await shownQuestion(page)).toBe(third);
  await expect(page.locator('.practice-status')).toHaveText("You're continuing the round you started earlier.");

  await page.getByRole('link', { name: 'Exit practice' }).click();
  await expect(page).toHaveURL(`${STUDYMATE_TEST_URL}/module/901`);
  await page.getByRole('link', { name: 'Start practice' }).click();
  await expect(counter(page)).toHaveText('Question 3 of 10');
  expect(await shownQuestion(page)).toBe(third);
});

test('Zwei Tabs: schon beantwortet → Hinweis und aktueller Stand statt einer zweiten Antwort', async ({ page, context }) => {
  await continueAsGuest(page);
  await page.goto(PRACTICE_901);
  await expect(counter(page)).toHaveText('Question 1 of 10');
  const other = await context.newPage();
  await other.goto(PRACTICE_901);
  await expect(counter(other)).toHaveText('Question 1 of 10');
  expect(await shownQuestion(other)).toBe(await shownQuestion(page));

  await answer(other, true);
  await wrongOption(page).click();
  await page.getByRole('button', { name: 'Check answer' }).click();
  await expect(page.locator('#notice-status'))
    .toHaveText('This question was already answered, maybe in another tab. Here is where your round stands now.');
  await expect(counter(page)).toHaveText('Question 2 of 10');
  await expect(questionHeading(page)).toBeFocused();
  // Gezählt ist nur die Antwort aus dem anderen Tab
  expect(await openRound(page)).toMatchObject({ answered: 1, correct: 1 });
});

test('Runde in einem anderen Tab ersetzt (404 und 409): ehrlicher Hinweis, neue Runde erst auf Wunsch', async ({ page, context }) => {
  const errors = collectPageErrors(page);
  await continueAsGuest(page);
  await page.goto(PRACTICE_901);
  await expect(counter(page)).toHaveText('Question 1 of 10');
  const ended = page.locator('.practice-panel');
  const message = "Your answer wasn't saved: this round has ended, maybe because a new round was started in another tab.";

  // Noch ohne Antwort: Die andere Auswahl löscht die Runde, die Antwort bekommt 404
  const other = await context.newPage();
  await other.goto(`${PRACTICE_901}?objective=2`);
  await expect(counter(other)).toHaveText('Question 1 of 4');
  await rightOption(page).click();
  await page.getByRole('button', { name: 'Check answer' }).click();
  await expect(ended).toContainText(message);
  await expect(ended).toBeFocused();
  await expect(counter(page)).toBeHidden();
  // Nichts gezählt, und die Runde im anderen Tab läuft weiter
  expect(await openRound(page)).toMatchObject({ answered: 0, total: 4 });

  await ended.getByRole('button', { name: 'Start a new round' }).click();
  await expect(counter(page)).toHaveText('Question 1 of 10');
  await expect(questionHeading(page)).toBeFocused();

  // Mit einer Antwort: Die andere Auswahl bricht die Runde ab, die nächste Antwort bekommt 409
  await answer(page, true);
  await page.getByRole('button', { name: 'Next question' }).click();
  await other.reload();
  await expect(counter(other)).toHaveText('Question 1 of 4');
  await rightOption(page).click();
  await page.getByRole('button', { name: 'Check answer' }).click();
  await expect(ended).toContainText(message);
  expect(await openRound(page)).toMatchObject({ answered: 0, total: 4 });
  // Die Antworten auf die gelöschte und die abgebrochene Runde meldet Chromium als 404 und 409
  expect(errors.filter((error) => !/status of (404|409)/.test(error)), 'Konsolenfehler').toEqual([]);
});

test('Session endet, während eine Frage offen ist: Hinweis und Weg zurück als Gast', async ({ page }) => {
  await continueAsGuest(page);
  await page.goto(PRACTICE_901);
  await expect(counter(page)).toHaveText('Question 1 of 10');
  // Abmelden wie aus einem anderen Gerät: Dieser Tab erfährt es erst mit der Antwort
  const signOut = await page.evaluate(async () => (await fetch('/api/auth/sign-out', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}',
  })).status);
  expect(signOut).toBe(200);
  await rightOption(page).click();
  await page.getByRole('button', { name: 'Check answer' }).click();
  await expect(page.locator('#notice-alert')).toHaveText('Your session has ended.');
  const guest = page.getByRole('button', { name: 'Continue as a guest' });
  await expect(guest).toBeFocused();
  await guest.click();
  await expect(counter(page)).toHaveText('Question 1 of 10');
});

test('Kontrastmodus (forced colors): Die gewählte Option bleibt erkennbar', async ({ page }) => {
  await page.emulateMedia({ forcedColors: 'active' });
  await continueAsGuest(page);
  await page.goto(PRACTICE_901);
  const options = page.locator('.answer-option');
  await expect(options).toHaveCount(4);
  await options.nth(1).click();
  // Fokus weg von der Option: Ein Fokusrahmen soll hier nichts beweisen
  await questionHeading(page).click();
  const seen = await page.evaluate(() => {
    // Vergleichsfarbe: was der Browser im Kontrastmodus für «Highlight» zeigt
    const probe = document.createElement('div');
    probe.style.backgroundColor = 'Highlight';
    document.body.append(probe);
    const highlight = getComputedStyle(probe).backgroundColor;
    probe.remove();
    return {
      active: matchMedia('(forced-colors: active)').matches,
      highlight,
      letters: [...document.querySelectorAll('.answer-letter')].map((el) => getComputedStyle(el).backgroundColor),
      widths: [...document.querySelectorAll('.answer-option')].map((el) => getComputedStyle(el).borderTopWidth),
    };
  });
  expect(seen.active, 'Kontrastmodus aktiv').toBe(true);
  expect(seen.letters[1], 'gewählt: Buchstabe in der Systemfarbe für Auswahl').toBe(seen.highlight);
  expect(seen.letters.filter((_, i) => i !== 1).every((color) => color !== seen.highlight), 'andere ohne').toBe(true);
  expect(seen.widths).toEqual(['2px', '3px', '2px', '2px']);
});

test('Antwort kommt nicht an: Wahl bleibt fest, «Try again» sendet dieselbe; nach dem Neuladen steht die Auswertung da', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name === 'phone', 'Ablauf wie am Desktop; allein die Wartezeiten zwischen den Versuchen dauern 15,5 s');
  test.setTimeout(120_000);
  const errors = collectPageErrors(page);
  await continueAsGuest(page);
  await page.goto(PRACTICE_901);
  await expect(counter(page)).toHaveText('Question 1 of 10');

  await page.route(ANSWERS, (route) => route.abort('internetdisconnected'));
  const wrong = wrongOption(page);
  await wrong.click();
  await page.getByRole('button', { name: 'Check answer' }).click();
  await expect(page.getByRole('button', { name: 'Checking…' })).toBeVisible();
  // Dauert es, steht es auch in der Live-Region
  await expect(page.locator('.feedback-area')).toHaveText('Checking your answer…');
  await expect(page.getByRole('alert').filter({ hasText: "Your answer couldn't be sent." }))
    .toHaveText("Your answer couldn't be sent. Check your connection and try again.", { timeout: 30_000 });
  const retry = page.getByRole('button', { name: 'Try again' });
  await expect(retry).toBeFocused();
  // Die Antwort ist gegeben: Eine andere Wahl ändert nichts mehr
  // force: Playwright klickt aria-disabled sonst nicht; im Browser kommt der Klick an
  await rightOption(page).click({ force: true });
  await expect(wrong).toHaveAttribute('aria-pressed', 'true');
  await page.unroute(ANSWERS);
  await retry.click();
  await expect(page.locator('.feedback-title')).toHaveText('Not quite - here is why.');
  expect(await openRound(page)).toMatchObject({ answered: 1, correct: 0 });

  // Neuladen, während die Antwort noch nicht angekommen ist: Sie geht danach hinaus, die Auswertung steht da
  await page.getByRole('button', { name: 'Next question' }).click();
  const second = await shownQuestion(page);
  await page.route(ANSWERS, (route) => route.abort('internetdisconnected'));
  await rightOption(page).click();
  await page.getByRole('button', { name: 'Check answer' }).click();
  await expect.poll(() => page.evaluate(() => localStorage.getItem('studymate-pending-answer'))).not.toBeNull();
  await page.reload();
  await page.unroute(ANSWERS);
  await expect(page.locator('.feedback-title')).toHaveText('Correct.');
  expect(await shownQuestion(page)).toBe(second);
  // 11: Die erste Antwort war falsch und kommt am Rundenende wieder
  await expect(counter(page)).toHaveText('Question 2 of 11');
  await expect(page.getByRole('button', { name: 'Next question' })).toBeVisible();
  expect(await page.evaluate(() => localStorage.getItem('studymate-pending-answer'))).toBeNull();
  expect(await openRound(page)).toMatchObject({ answered: 2, correct: 1 });
  // Die abgebrochenen Versuche meldet Chromium als Netzfehler; andere Fehler gibt es nicht
  expect(errors.filter((error) => !error.includes('net::ERR_INTERNET_DISCONNECTED')), 'Konsolenfehler').toEqual([]);
});

test('Alles gemeistert: ehrlicher Hinweis; 7 Tage später kommen gemeisterte Fragen als «Review» wieder', async ({ page }) => {
  await continueAsGuest(page);
  // Zwei Runden zu Handlungsziel 3 alles richtig (über die API der Seite): danach alles gemeistert
  const roundId = await page.evaluate(async () => {
    /** @param {string} url @param {unknown} body */
    const post = async (url, body) => (await fetch(url, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    })).json();
    let id = '';
    for (let i = 0; i < 5; i++) {
      let { round } = await post('/api/practice/rounds', { module: '901', objective: 3 });
      if (!round) break;
      id = round.id;
      while (round.current) {
        const choice = round.current.options.findIndex((/** @type {string} */ option) => option.startsWith('Richtige Antwort'));
        ({ round } = await post(`/api/practice/rounds/${round.id}/answers`, { position: round.current.position, choice, clientId: crypto.randomUUID() }));
      }
    }
    return id;
  });
  await page.goto(`${PRACTICE_901}?objective=3`);
  const panel = page.locator('.practice-panel');
  await expect(panel).toContainText("You've mastered every question in objective 3 of M901.");
  await expect(panel).toContainText('Mastered questions come back for review 7 days after you last answered them.');
  await expect(page.getByRole('link', { name: 'Back to module' })).toHaveAttribute('href', '/module/901');

  // Zuletzt vor 8 Tagen beantwortet: fällig
  const db = new DatabaseSync(DB_FILE);
  try {
    db.exec('PRAGMA busy_timeout = 5000');
    const userId = db.prepare('SELECT user_id FROM practice_round WHERE id = ?').get(roundId)?.user_id;
    expect(userId).toBeTruthy();
    db.prepare('UPDATE question_state SET updated_at = ? WHERE user_id = ?').run(new Date(Date.now() - 8 * DAY).toISOString(), String(userId));
  } finally {
    db.close();
  }
  await page.reload();
  await expect(counter(page)).toHaveText('Question 1 of 4');
  await expect(page.locator('.chip-review')).toHaveText('Review');
  await answer(page, true);
});

test('Ohne Fragen, unbekanntes Handlungsziel, Modul nicht bereit: ehrliche Hinweise ohne Runde', async ({ page }) => {
  const errors = collectPageErrors(page);
  await continueAsGuest(page);
  await page.goto(`${STUDYMATE_TEST_URL}/module/904/practice`);
  await expect(page.locator('.practice-panel')).toContainText('There are no questions for this module yet.');
  await expect(counter(page)).toBeHidden();
  await page.getByRole('link', { name: 'Back to module' }).click();
  await expect(page).toHaveURL(`${STUDYMATE_TEST_URL}/module/904`);
  await expect(page.getByText('There are no practice questions for M904 yet.')).toBeVisible();
  await expect(page.getByRole('link', { name: 'Start practice' })).toHaveCount(0);
  await expect(page.getByRole('link', { name: /^Practise objective/ })).toHaveCount(0);
  const posts = startRequests(page);
  await page.goto(`${STUDYMATE_TEST_URL}/module/904/practice?objective=2`);
  await expect(page.locator('.practice-panel')).toContainText('There are no questions for objective 2 yet.');

  await page.goto(`${PRACTICE_901}?objective=9`);
  const problem = page.getByRole('main').getByRole('alert');
  await expect(problem).toContainText("This link doesn't match a learning objective of M901.");
  expect(posts, 'Ziel gibt es nicht: keine Runde').toEqual([]);
  await page.goto(`${PRACTICE_901}?objective=abc`);
  await expect(problem).toContainText("This link doesn't match a learning objective of M901.");
  expect(posts, 'keine Zahl: keine Runde').toEqual([]);

  await page.goto(`${STUDYMATE_TEST_URL}/module/902/practice`);
  await expect(problem).toContainText("M902 isn't available for practice yet.");
  expect(posts, 'Modul nicht bereit: keine Runde').toEqual([]);
  await problem.getByRole('link', { name: 'Back to module' }).click();
  await expect(page).toHaveURL(`${STUDYMATE_TEST_URL}/module/902`);
  expect(errors, 'Konsolenfehler').toEqual([]);
});

test('Server nicht erreichbar: ehrliche Meldung, «Try again» lädt die Runde', async ({ page }) => {
  await continueAsGuest(page);
  await page.route('**/api/practice/rounds', (route) => route.abort('internetdisconnected'));
  await page.goto(PRACTICE_901);
  const problem = page.getByRole('main').getByRole('alert');
  await expect(problem).toContainText("StudyMate can't be reached. Check your connection and try again.");
  await expect(page.locator('.practice-status')).toBeEmpty();
  await page.unroute('**/api/practice/rounds');
  await problem.getByRole('button', { name: 'Try again' }).click();
  await expect(counter(page)).toHaveText('Question 1 of 10');
  await expect(questionHeading(page)).toBeFocused();
});

for (const scheme of /** @type {const} */ (['light', 'dark'])) {
  test(`Layout und Zugänglichkeit (${scheme}): ohne Session, Frage mit Tipp, Auswertung, Rundenende`, async ({ page }, testInfo) => {
    test.setTimeout(120_000);
    const errors = collectPageErrors(page);
    await page.emulateMedia({ colorScheme: scheme });
    const project = testInfo.project.name;
    // Scrollleiste über alle Breiten nur in Hell: Die Farben ändern keine Masse
    const widths = scheme === 'light' ? widthsFor(project) : [];
    /** @param {string} name */
    const check = async (name) => {
      await settle(page);
      await page.screenshot({ path: screenshotPath('practice', `${project}-${scheme}-${name}.png`), fullPage: true });
      expect(await widthsWithOverflow(page, widths), `${name}: Scrollleiste`).toEqual([]);
      expect(await smallTapTargets(page), `${name}: Tippziele unter 44 × 44 px`).toEqual([]);
      expect(await axeViolations(page), `${name}: axe`).toEqual([]);
      expect(await overlappingElements(page), `${name}: Überlappungen`).toEqual([]);
    };

    await page.goto(`${PRACTICE_901}?objective=1`);
    await expect(page.getByRole('button', { name: 'Continue as a guest' })).toBeVisible();
    await check('no-session');
    await page.getByRole('button', { name: 'Continue as a guest' }).click();
    await expect(questionHeading(page)).toBeFocused();

    // Bis zu einer Frage mit Tipp (ungerade Nummer); die anderen richtig beantworten
    while ((await shownQuestion(page)) % 2 === 0) {
      await answer(page, true);
      await page.getByRole('button', { name: 'Next question' }).click();
    }
    await page.getByRole('button', { name: 'Hint' }).click();
    await page.locator('.answer-option').first().click();
    await check('question');
    const tab = await tabThrough(page);
    expect(tab.invisible, 'Fokus ohne sichtbaren Rahmen').toEqual([]);
    expect(tab.obscured, 'Fokus unter der Kopfzeile').toEqual([]);

    await wrongOption(page).click();
    await page.getByRole('button', { name: 'Check answer' }).click();
    await expect(page.locator('.feedback-title')).toHaveText('Not quite - here is why.');
    await check('result-wrong');
    const focus = await tabThrough(page);
    expect(focus.invisible, 'Fokus ohne sichtbaren Rahmen (Auswertung)').toEqual([]);

    // Rest der Runde richtig, dann die Zusammenfassung
    for (;;) {
      const next = page.getByRole('button', { name: /^(Next question|See results)$/ });
      const label = await next.textContent();
      await next.click();
      if (label === 'See results') break;
      await answer(page, true);
    }
    await expect(page.getByRole('region', { name: 'Round complete' })).toBeVisible();
    await check('summary');
    expect(errors, 'Konsolenfehler').toEqual([]);
  });
}

test.describe('Textabstände nach WCAG 1.4.12', () => {
  test.use({ bypassCSP: true });

  test('Frage und Auswertung bleiben mit grösseren Abständen lesbar, ohne Scrollleiste', async ({ page }) => {
    await continueAsGuest(page);
    await page.goto(`${PRACTICE_901}?objective=1`);
    await expect(questionHeading(page)).toBeVisible();
    await page.addStyleTag({ content: WCAG_TEXT_SPACING });
    expect(await widthsWithOverflow(page, [320, 375, 768, 1280]), 'Frage').toEqual([]);
    await answer(page, false);
    expect(await widthsWithOverflow(page, [320, 375, 768, 1280]), 'Auswertung').toEqual([]);
    expect(await overlappingElements(page), 'Überlappungen').toEqual([]);
  });
});
