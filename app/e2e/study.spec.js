// Feste Inhalte im Browser: Auswahl auf dem Dashboard, schriftlicher Teil mit Musterlösung und
// Selbstprüfung, Begriffe; ohne Anmeldung, ohne KI. Dazu Layout und Zugänglichkeit hell und dunkel.
import { expect, test } from '@playwright/test';
import { STUDYMATE_TEST_URL } from '../playwright.config.js';
import {
  axeViolations, collectPageErrors, overlappingElements, screenshotPath, settle, smallTapTargets, tabThrough, unlabeledFields, widthsFor,
  widthsWithOverflow,
} from './layout-checks.js';

const MODULE = `${STUDYMATE_TEST_URL}/module/901`;

test('Dashboard → schriftlicher Teil: antworten, Musterlösung zeigen und verbergen, selbst prüfen', async ({ page }) => {
  const errors = collectPageErrors(page);
  await page.goto(MODULE);
  const study = page.getByRole('region', { name: 'Study material' });
  await expect(study.getByRole('link')).toHaveText([
    /Multiple choice\s+12 questions, ten per round/, /Written part\s+2 questions with model answers/, /Key terms\s+3 terms with abbreviations/,
  ]);
  await study.getByRole('link', { name: /Written part/ }).click();
  await expect(page).toHaveURL(`${MODULE}/written`);
  await expect(page).toHaveTitle('Written part M901 · StudyMate');
  const heading = page.getByRole('heading', { level: 1 });
  await expect(heading).toHaveText('Written part');
  await expect(heading).toBeFocused();

  // Nach Handlungsziel geordnet; Markup im Inhalt bleibt Text
  const tasks = page.locator('.written-task');
  await expect(tasks).toHaveCount(2);
  await expect(tasks.first()).toContainText('Question 1 of 2 · Objective 1');
  await expect(tasks.first()).toContainText('Erkläre den Testdienst <b>.');

  await page.getByRole('textbox', { name: 'Your answer to question 1' }).fill('Meine Antwort');
  await expect(page.getByText('Erste Musterlösung.')).toBeHidden();
  await page.getByRole('button', { name: 'Show model answer to question 1' }).click();
  const hide = page.getByRole('button', { name: 'Hide model answer to question 1' });
  await expect(hide).toHaveAttribute('aria-expanded', 'true');
  await expect(page.getByText('Erste Musterlösung.')).toBeVisible();
  await expect(page.getByText('Zweite Musterlösung.')).toBeHidden();
  await page.getByRole('checkbox', { name: 'Punkt A' }).check();
  await hide.click();
  await expect(page.getByText('Erste Musterlösung.')).toBeHidden();
  await expect(page.getByRole('textbox', { name: 'Your answer to question 1' })).toHaveValue('Meine Antwort');
  expect(errors, 'Konsolenfehler').toEqual([]);
});

test('Begriffe: alphabetisch, Abkürzung nur, wo es eine gibt', async ({ page }) => {
  await page.goto(MODULE);
  await page.getByRole('link', { name: /Key terms/ }).click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Key terms');
  await expect(page.getByRole('term')).toHaveText([/^\s*Änderungsprotokoll\s*$/, /^\s*Testdienst\s*$/, /^\s*ZTP\s+Zeitdienst-Testprotokoll\s*$/]);
  await page.getByRole('link', { name: 'Back to module' }).click();
  await expect(page).toHaveURL(MODULE);
});

test('Modul ohne feste Inhalte, unbekanntes Modul und Fehler mit neuem Versuch', async ({ page }) => {
  await page.goto(`${STUDYMATE_TEST_URL}/module/904`);
  await expect(page.getByRole('region', { name: 'Learning objectives' })).toBeVisible();
  await expect(page.getByRole('region', { name: 'Study material' })).toHaveCount(0);
  await page.goto(`${STUDYMATE_TEST_URL}/module/904/terms`);
  await expect(page.getByText('There are no key terms for M904 yet.')).toBeVisible();
  await page.goto(`${STUDYMATE_TEST_URL}/module/999/written`);
  await expect(page.getByText("M999 isn't on StudyMate's module list. Check the number and try again.")).toBeVisible();

  await page.route('**/api/modules/901/study', (route) => route.abort());
  await page.goto(`${MODULE}/terms`);
  await expect(page.getByRole('alert').filter({ hasText: "StudyMate can't be reached." })).toBeVisible();
  await page.unroute('**/api/modules/901/study');
  await page.getByRole('button', { name: 'Try again' }).click();
  await expect(page.getByRole('term')).toHaveCount(3);
});

for (const scheme of /** @type {const} */ (['light', 'dark'])) {
  for (const section of ['', '/written', '/terms']) {
    test(`Layout und Zugänglichkeit ${scheme}: /module/901${section}`, async ({ page }, testInfo) => {
      const errors = collectPageErrors(page);
      await page.emulateMedia({ colorScheme: scheme, reducedMotion: 'reduce' });
      await page.goto(`${MODULE}${section}`);
      if (section === '/written') await page.getByRole('button', { name: 'Show model answer to question 1' }).click();
      else await expect(page.locator(section ? '.term' : '.study-link').first()).toBeVisible();
      await settle(page);
      await page.screenshot({ path: screenshotPath(`${testInfo.project.name}-${scheme}-study${section.replace('/', '-')}.png`), fullPage: true });
      expect(await axeViolations(page), 'axe').toEqual([]);
      expect(await smallTapTargets(page), 'Tippziele').toEqual([]);
      expect(await unlabeledFields(page), 'Felder ohne Label').toEqual([]);
      expect(await overlappingElements(page), 'Überlappungen').toEqual([]);
      const tab = await tabThrough(page);
      expect(tab.stops, 'Tab-Rundgang').toBeGreaterThan(2);
      expect(tab.invisible, 'Fokus ohne sichtbaren Rahmen').toEqual([]);
      expect(tab.obscured, 'Fokus unter der Kopfzeile').toEqual([]);
      expect(await widthsWithOverflow(page, widthsFor(testInfo.project.name)), 'Scrollleiste').toEqual([]);
      expect(errors, 'Konsolenfehler').toEqual([]);
    });
  }
}
