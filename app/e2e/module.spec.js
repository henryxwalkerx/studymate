// Modulseite im Browser: Dashboard, ehrliche Hinweise für nicht vorbereitete oder unbekannte
// Module, Prüfungsdatum als Gast, «My modules» auf der Startseite, Fehler und neuer Versuch.
// Daten: synthetischer Katalog (901 vorbereitet, 902 ohne Beschreibung, 903 ausserhalb des Pilots).
import { expect, test } from '@playwright/test';
import { STUDYMATE_TEST_URL } from '../playwright.config.js';
import {
  axeViolations, collectPageErrors, overlappingElements, screenshotPath, settle, smallTapTargets, tabThrough,
  unlabeledFields, widthsFor, widthsWithOverflow,
} from './layout-checks.js';

const TITLE_901 = 'M901 - Testmodul Serverdienste einrichten';
// Fester Tag im nächsten Jahr: liegt immer im erlaubten Bereich und nie im September («Sep»/«Sept»)
const NEXT_YEAR = new Date().getUTCFullYear() + 1;
const EXAM_DATE = `${NEXT_YEAR}-03-15`;
const EXAM_DATE_TEXT = `15 Mar ${NEXT_YEAR}`;

/**
 * Macht den Browser zum Gast (jeder Test bekommt einen eigenen).
 * @param {import('@playwright/test').Page} page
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

test('Dashboard ohne Session: Handlungsziele, Quelle, offizieller Link, Hinweis zum Anmelden', async ({ page }) => {
  const errors = collectPageErrors(page);
  await page.goto(`${STUDYMATE_TEST_URL}/module/901`);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(TITLE_901);
  await expect(page).toHaveTitle('M901 · StudyMate');
  await expect(page.getByText('3 learning objectives · Version 2.0')).toBeVisible();

  const objectives = page.getByRole('region', { name: 'Learning objectives' }).getByRole('listitem');
  await expect(objectives).toHaveCount(3);
  await expect(objectives.first()).toContainText('Erstes Testziel mit einem Zeilenumbruch.');
  await expect(page.getByRole('region', { name: 'Learning objectives' }).getByRole('list')).toHaveAttribute('lang', 'de');

  const nextTest = page.getByRole('region', { name: 'Next test' });
  await expect(nextTest).toContainText('Sign in or continue as a guest to save the date of your next test.');
  await expect(nextTest.getByRole('textbox')).toHaveCount(0);
  await expect(nextTest.getByRole('link', { name: 'Sign in' })).toHaveAttribute('href', '/login');
  await expect(nextTest.getByRole('button', { name: 'Continue as a guest' })).toBeVisible();

  await expect(page.getByText(/Official module description from the Modulbaukasten of ICT-Berufsbildung Schweiz, version 2\.0, dated 01\.02\.2026\./))
    .toBeVisible();
  const official = page.getByRole('link', { name: 'View the official description (opens in a new tab)' });
  await expect(official).toHaveAttribute('href', 'https://www.modulbaukasten.ch/module/901/2/de-DE');
  await expect(official).toHaveAttribute('target', '_blank');
  await expect(official).toHaveAttribute('rel', 'noopener noreferrer');

  // Ohne Session merkt sich StudyMate nichts
  const myModules = await (await page.request.get(`${STUDYMATE_TEST_URL}/api/my-modules`)).json();
  expect(myModules.modules).toEqual([]);
  expect(errors, 'Konsolenfehler').toEqual([]);
});

test('Startseite → Modul → «Start page» → Zurück/Vor: Fokus und Titel stimmen', async ({ page }) => {
  await page.goto(STUDYMATE_TEST_URL);
  await page.getByRole('textbox', { name: 'Module number' }).fill('m 901');
  await page.getByRole('button', { name: 'Look up' }).click();
  const heading = page.getByRole('heading', { level: 1 });
  await expect(heading).toHaveText(TITLE_901);
  await expect(heading).toBeFocused();

  await page.getByRole('link', { name: 'Start page' }).click();
  await expect(page).toHaveURL(`${STUDYMATE_TEST_URL}/`);
  await expect(heading).toHaveText('Learn smarter for your IT modules.');
  await expect(heading).toBeFocused();
  await expect(page).toHaveTitle('StudyMate');

  await page.goBack();
  await expect(heading).toHaveText(TITLE_901);
  await page.goForward();
  await expect(heading).toHaveText('Learn smarter for your IT modules.');
});

const UNAVAILABLE = [
  { number: '902', text: "M902 is part of the GBC pilot, but its official description hasn't been prepared in StudyMate yet.", official: true },
  { number: '903', text: "M903 isn't part of the GBC pilot yet.", official: true },
  { number: '999', text: "M999 isn't on StudyMate's module list. Check the number and try again.", official: false },
];
for (const target of UNAVAILABLE) {
  test(`M${target.number}: ehrlicher Hinweis statt Dashboard`, async ({ page }) => {
    const errors = collectPageErrors(page);
    await page.goto(`${STUDYMATE_TEST_URL}/module/${target.number}`);
    await expect(page.getByText(target.text)).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Learning objectives' })).toHaveCount(0);
    await expect(page.getByRole('link', { name: /official description/ })).toHaveCount(target.official ? 1 : 0);
    await page.getByRole('link', { name: 'Look up another module' }).click();
    await expect(page).toHaveURL(`${STUDYMATE_TEST_URL}/`);
    await expect(page.getByRole('heading', { level: 1 })).toBeFocused();
    expect(errors, 'Konsolenfehler').toEqual([]);
  });
}

test('Nur kanonische Modul-Adressen: /module/M901 und /module/0901 sind echte 404', async ({ page }) => {
  for (const path of ['/module/M901', '/module/0901', '/module/90']) {
    const response = await page.goto(`${STUDYMATE_TEST_URL}${path}`);
    expect(response?.status(), path).toBe(404);
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Page not found.');
  }
});

test('Gast: Prüfungsdatum speichern, bleibt nach dem Neuladen, erscheint unter «My modules», lässt sich entfernen', async ({ page }, testInfo) => {
  const errors = collectPageErrors(page);
  await continueAsGuest(page);
  // Noch kein Modul geöffnet: keine Liste
  const firstList = page.waitForResponse(`${STUDYMATE_TEST_URL}/api/my-modules`);
  await page.reload();
  await firstList;
  await expect(page.getByRole('heading', { name: 'My modules' })).toHaveCount(0);

  await page.goto(`${STUDYMATE_TEST_URL}/module/901`);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(TITLE_901);
  const nextTest = page.getByRole('region', { name: 'Next test' });
  const dateInput = nextTest.getByLabel('Date of your next test in M901');
  const status = nextTest.getByRole('status');
  const alert = nextTest.getByRole('alert');
  await expect(dateInput).toHaveValue('');
  await expect(status).toBeEmpty();

  // Leeres Feld ohne gespeichertes Datum: Hinweis statt Anfrage
  await nextTest.getByRole('button', { name: 'Save date' }).click();
  await expect(alert).toHaveText('Choose the date of your next test first.');
  await expect(dateInput).toHaveAttribute('aria-invalid', 'true');
  await expect(dateInput).toBeFocused();

  await dateInput.fill(EXAM_DATE);
  await expect(alert).toBeEmpty();
  await expect(dateInput).not.toHaveAttribute('aria-invalid', 'true');
  await nextTest.getByRole('button', { name: 'Save date' }).click();
  await expect(status).toHaveText(`Saved: test on ${EXAM_DATE_TEXT}.`);

  await page.reload();
  await expect(dateInput).toHaveValue(EXAM_DATE);
  await expect(status).toHaveText(`Saved: test on ${EXAM_DATE_TEXT}.`);

  // Datum ausserhalb des erlaubten Bereichs: Meldung mit dem Bereich, keine Anfrage, gespeichertes Datum bleibt
  await expect(dateInput).toHaveAttribute('min', /^\d{4}-\d{2}-\d{2}$/);
  await expect(dateInput).toHaveAttribute('max', /^\d{4}-\d{2}-\d{2}$/);
  /** @type {string[]} */
  const puts = [];
  page.on('request', (request) => {
    if (request.method() === 'PUT') puts.push(request.url());
  });
  await dateInput.fill(`${NEXT_YEAR + 5}-01-01`);
  await expect(status).toBeEmpty();
  await nextTest.getByRole('button', { name: 'Save date' }).click();
  await expect(alert).toHaveText(/^Choose a date between \d{1,2} [A-Z][a-z]{2,3} \d{4} and \d{1,2} [A-Z][a-z]{2,3} \d{4}\.$/);
  expect(puts, 'keine Anfrage für ein ungültiges Datum').toEqual([]);
  await page.reload();
  await expect(dateInput).toHaveValue(EXAM_DATE);

  // Halb ausgefülltes Datum löscht das gespeicherte nicht. Nur am Desktop möglich: Das Feld hat dort
  // Segmente für Tag, Monat und Jahr; auf dem Handy wählt man das Datum als Ganzes.
  if (testInfo.project.name === 'desktop') {
    await dateInput.fill('');
    await dateInput.focus();
    await page.keyboard.type('03');
    await nextTest.getByRole('button', { name: 'Save date' }).click();
    await expect(alert).toHaveText('Enter a complete date with day, month and year, or clear all parts to remove the date.');
    await page.reload();
    await expect(dateInput).toHaveValue(EXAM_DATE);
  }

  // Startseite: «My modules» mit Titel und Datum
  await page.getByRole('link', { name: 'Start page' }).click();
  const entry = page.getByRole('region', { name: 'My modules' }).getByRole('link');
  await expect(entry).toHaveCount(1);
  await expect(entry).toContainText(TITLE_901);
  await expect(entry).toContainText(`Test on ${EXAM_DATE_TEXT}`);
  await settle(page);
  await page.screenshot({ path: screenshotPath('studymate', `${testInfo.project.name}-home-my-modules.png`), fullPage: true });
  expect(await widthsWithOverflow(page, widthsFor(testInfo.project.name)), 'Scrollleiste').toEqual([]);
  expect(await smallTapTargets(page), 'Tippziele unter 44 × 44 px').toEqual([]);
  expect(await axeViolations(page), 'axe').toEqual([]);
  expect(await overlappingElements(page), 'Überlappungen').toEqual([]);

  // Über «My modules» zurück und das Datum entfernen
  await entry.click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(TITLE_901);
  await dateInput.fill('');
  await nextTest.getByRole('button', { name: 'Save date' }).click();
  await expect(status).toHaveText('Test date removed.');
  await page.reload();
  await expect(dateInput).toHaveValue('');
  expect(errors, 'Konsolenfehler').toEqual([]);
});

for (const scheme of /** @type {const} */ (['light', 'dark'])) {
  test(`Dashboard als Gast (${scheme}): Layout, Tippziele, Zugänglichkeit`, async ({ page }, testInfo) => {
    const errors = collectPageErrors(page);
    await page.emulateMedia({ colorScheme: scheme });
    await continueAsGuest(page);
    await page.goto(`${STUDYMATE_TEST_URL}/module/901`);
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(TITLE_901);
    await expect(page.getByLabel('Date of your next test in M901')).toBeVisible();
    await settle(page);
    await page.screenshot({
      path: screenshotPath('studymate', `${testInfo.project.name}-module-guest-${scheme}.png`),
      fullPage: true,
    });
    expect(await widthsWithOverflow(page, widthsFor(testInfo.project.name)), 'Scrollleiste').toEqual([]);
    expect(await smallTapTargets(page), 'Tippziele unter 44 × 44 px').toEqual([]);
    expect(await axeViolations(page), 'axe').toEqual([]);
    const tab = await tabThrough(page);
    expect(tab.invisible, 'Fokus ohne sichtbaren Rahmen').toEqual([]);
    expect(tab.obscured, 'Fokus unter der Kopfzeile').toEqual([]);
    expect(await unlabeledFields(page), 'Felder ohne Beschriftung').toEqual([]);
    expect(await overlappingElements(page), 'Überlappungen').toEqual([]);
    expect(errors, 'Konsolenfehler').toEqual([]);
  });
}

test('Server nicht erreichbar: ehrliche Meldung, «Try again» lädt neu, Fokus auf der Überschrift', async ({ page }, testInfo) => {
  await page.route('**/api/modules/901', (route) => route.abort('internetdisconnected'));
  await page.goto(`${STUDYMATE_TEST_URL}/module/901`);
  await expect(page.getByRole('main').getByRole('alert')).toHaveText("StudyMate can't be reached. Check your connection and try again.");
  // Es lädt nichts mehr, also steht auch nicht mehr «Looking up» da
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('M901');
  await settle(page);
  await page.screenshot({ path: screenshotPath('studymate', `${testInfo.project.name}-module-offline.png`) });

  await page.unroute('**/api/modules/901');
  await page.getByRole('button', { name: 'Try again' }).click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(TITLE_901);
  await expect(page.getByRole('heading', { level: 1 })).toBeFocused();
});

test('Zurück während des Ladens: Die verspätete Antwort ersetzt die Startseite nicht', async ({ page }) => {
  /** @type {() => void} */
  let release = () => {};
  const gate = new Promise((resolve) => {
    release = () => resolve(undefined);
  });
  await page.route('**/api/modules/901', async (route) => {
    await gate;
    await route.continue().catch(() => {});
  });
  await page.goto(STUDYMATE_TEST_URL);
  await page.getByRole('textbox', { name: 'Module number' }).fill('901');
  await page.getByRole('button', { name: 'Look up' }).click();
  const heading = page.getByRole('heading', { level: 1 });
  await expect(heading).toHaveText('Looking up M901');
  // Die Ladeanzeige (daneben gibt es eine unsichtbare Live-Region für die KI-Aufgaben)
  await expect(page.getByRole('main').locator('.module-status')).toHaveText('Looking up the official module description…');

  await page.goBack();
  await expect(heading).toHaveText('Learn smarter for your IT modules.');
  release();
  await page.waitForTimeout(500);
  await expect(heading).toHaveText('Learn smarter for your IT modules.');
  await expect(page).toHaveURL(`${STUDYMATE_TEST_URL}/`);
});

test('Dashboard: «Continue as a guest» bleibt auf der Seite, danach Datumsfeld mit Fokus und Hinweis für Gäste', async ({ page }, testInfo) => {
  const errors = collectPageErrors(page);
  await page.goto(`${STUDYMATE_TEST_URL}/module/901`);
  const nextTest = page.getByRole('region', { name: 'Next test' });
  await nextTest.getByRole('button', { name: 'Continue as a guest' }).click();
  const dateInput = nextTest.getByLabel('Date of your next test in M901');
  await expect(dateInput).toBeVisible();
  await expect(dateInput).toBeFocused();
  await expect(page).toHaveURL(`${STUDYMATE_TEST_URL}/module/901`);
  await expect(page.locator('#notice-status')).toHaveText("You're using StudyMate as a guest.");
  await expect(nextTest).toContainText('As a guest, your modules and test dates stay in this browser as long as you open StudyMate at least once a week. Sign in to keep them.');
  await settle(page);
  await page.screenshot({ path: screenshotPath('studymate', `${testInfo.project.name}-module-guest-hint.png`), fullPage: true });
  expect(await axeViolations(page), 'axe').toEqual([]);
  expect(await smallTapTargets(page), 'Tippziele unter 44 × 44 px').toEqual([]);
  expect(errors, 'Konsolenfehler').toEqual([]);
});

test('Datum: speichern, leeren, wieder speichern ohne Neuladen; Doppelklick schickt genau eine Anfrage', async ({ page }) => {
  await continueAsGuest(page);
  await page.goto(`${STUDYMATE_TEST_URL}/module/901`);
  const nextTest = page.getByRole('region', { name: 'Next test' });
  const dateInput = nextTest.getByLabel('Date of your next test in M901');
  const status = nextTest.getByRole('status');
  const save = nextTest.getByRole('button', { name: 'Save date' });
  /** @type {string[]} */
  const puts = [];
  page.on('request', (request) => {
    if (request.method() === 'PUT') puts.push(request.url());
  });

  await dateInput.fill(EXAM_DATE);
  await save.dblclick();
  await expect(status).toHaveText(`Saved: test on ${EXAM_DATE_TEXT}.`);
  expect(puts, 'Doppelklick: eine Anfrage').toHaveLength(1);

  await dateInput.fill('');
  await save.click();
  await expect(status).toHaveText('Test date removed.');
  await dateInput.fill(EXAM_DATE);
  await save.click();
  await expect(status).toHaveText(`Saved: test on ${EXAM_DATE_TEXT}.`);
  expect(puts).toHaveLength(3);
});

test('Ohne Modulkatalog: ehrlicher Hinweis statt «Check the number»', async ({ page }) => {
  await page.route('**/api/modules/123', (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({ number: '123', state: 'no_catalog', officialUrl: null, catalogTitle: null, module: null, canSave: false, examDate: null }),
  }));
  await page.goto(`${STUDYMATE_TEST_URL}/module/123`);
  await expect(page.getByText("StudyMate's module list isn't available right now, so M123 can't be looked up. Try again later.")).toBeVisible();
  await expect(page.getByText(/Check the number/)).toHaveCount(0);
});

test('Screenreader: Nach dem Laden bekommt eine neue Überschrift den Fokus (wird angesagt)', async ({ page }) => {
  await page.goto(STUDYMATE_TEST_URL);
  /** @type {() => void} */
  let release = () => {};
  const gate = new Promise((resolve) => {
    release = () => resolve(undefined);
  });
  await page.route('**/api/modules/901', async (route) => {
    await gate;
    await route.continue().catch(() => {});
  });
  await page.getByRole('textbox', { name: 'Module number' }).fill('901');
  await page.getByRole('button', { name: 'Look up' }).click();
  const heading = page.getByRole('heading', { level: 1 });
  await expect(heading).toHaveText('Looking up M901');
  await expect(heading).toBeFocused();
  // Das Element merken (ein Attribut ginge nicht: die neue Überschrift übernimmt die Attribute)
  await page.evaluate(() => { /** @type {any} */ (window).loadingHeading = document.querySelector('h1'); });
  release();
  await expect(heading).toHaveText('M901 - Testmodul Serverdienste einrichten');
  await expect(heading).toBeFocused();
  expect(await page.evaluate(() => document.activeElement === /** @type {any} */ (window).loadingHeading), 'neues Element').toBe(false);
});
