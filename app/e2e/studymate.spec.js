// Browser-Prüfung für StudyMate: jede Seite bei 375 px (Handy) und 1440 px, hell und dunkel.
import { expect, test } from '@playwright/test';
import { STUDYMATE_TEST_URL } from '../playwright.config.js';
import { axeViolations, collectPageErrors, settle, smallTapTargets, tabThrough, widthsWithOverflow } from './layout-checks.js';

const PAGES = [
  { name: 'home', path: '/', status: 200, heading: 'Learn smarter for your IT modules.' },
  { name: 'not-found', path: '/does-not-exist', status: 404, heading: 'Page not found.' },
];

for (const target of PAGES) {
  for (const scheme of /** @type {const} */ (['light', 'dark'])) {
    test(`«${target.name}» (${scheme}): Layout, Tippziele, Zugänglichkeit, keine Fehler`, async ({ page }, testInfo) => {
      const errors = collectPageErrors(page);
      await page.emulateMedia({ colorScheme: scheme });
      const response = await page.goto(`${STUDYMATE_TEST_URL}${target.path}`);
      expect(response?.status(), 'HTTP-Status').toBe(target.status);
      await expect(page.getByRole('heading', { level: 1 })).toHaveText(target.heading);
      await settle(page);

      await page.screenshot({
        path: `test-results/screens/studymate/${testInfo.project.name}-${target.name}-${scheme}.png`,
        fullPage: true,
      });

      expect(await widthsWithOverflow(page), 'Breiten mit horizontaler Scrollleiste').toEqual([]);
      expect(await smallTapTargets(page), 'Tippziele unter 44 × 44 px').toEqual([]);
      expect(await page.locator('h1').count(), 'genau eine h1').toBe(1);
      expect(await axeViolations(page), 'axe').toEqual([]);
      const tab = await tabThrough(page);
      expect(tab.stops, 'erreichbare Elemente').toBeGreaterThan(0);
      expect(tab.invisible, 'Fokus ohne sichtbaren Rahmen').toEqual([]);
      expect(errors, 'Konsolenfehler').toEqual([]);
    });
  }
}

test.describe('Modulsuche', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto(STUDYMATE_TEST_URL);
  });

  test('leere Eingabe: Fehlermeldung, aria-invalid, Fokus im Feld', async ({ page }, testInfo) => {
    await page.getByRole('button', { name: 'Generate' }).click();
    await expect(page.getByRole('alert')).toHaveText('Enter a module number, for example M123.');
    const input = page.getByRole('textbox', { name: 'Module number' });
    await expect(input).toHaveAttribute('aria-invalid', 'true');
    await expect(input).toBeFocused();
    await page.screenshot({ path: `test-results/screens/studymate/${testInfo.project.name}-home-error.png` });
  });

  for (const value of ['abc', '12', 'M 1234', 'M0']) {
    test(`ungültig «${value}»: Fehlermeldung`, async ({ page }) => {
      await page.getByRole('textbox', { name: 'Module number' }).fill(value);
      await page.keyboard.press('Enter');
      await expect(page.getByRole('alert')).toHaveText('That is not a module number. Enter one like M123.');
    });
  }

  for (const [value, label] of [['m 123', 'M123'], ['123', 'M123'], [' 0117 ', 'M117']]) {
    test(`gültig «${value}»: ehrlicher Hinweis, kein Seitenwechsel`, async ({ page }, testInfo) => {
      await page.getByRole('textbox', { name: 'Module number' }).fill(value);
      await page.getByRole('button', { name: 'Generate' }).click();
      await expect(page.getByRole('status')).toHaveText(`${label} is a valid module number. Looking up modules isn't connected yet.`);
      await expect(page.getByRole('alert')).toBeEmpty();
      await expect(page).toHaveURL(`${STUDYMATE_TEST_URL}/`);
      if (value === 'm 123') {
        await page.screenshot({ path: `test-results/screens/studymate/${testInfo.project.name}-home-status.png` });
      }
    });
  }

  test('Tippen löscht eine alte Meldung', async ({ page }) => {
    const input = page.getByRole('textbox', { name: 'Module number' });
    await page.getByRole('button', { name: 'Generate' }).click();
    await input.fill('M1');
    await expect(page.getByRole('alert')).toBeEmpty();
    await expect(input).not.toHaveAttribute('aria-invalid', 'true');
  });
});

test('404-Seite: zurück zur Startseite per Link, Fokus auf der Überschrift', async ({ page }) => {
  await page.goto(`${STUDYMATE_TEST_URL}/nope`);
  await expect(page).toHaveTitle('Page not found · StudyMate');
  await page.getByRole('link', { name: 'Back to the start page' }).click();
  await expect(page).toHaveURL(`${STUDYMATE_TEST_URL}/`);
  await expect(page).toHaveTitle('StudyMate');
  await expect(page.getByRole('heading', { level: 1 })).toBeFocused();
  await page.goBack();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Page not found.');
});

test('Hell/Dunkel: Umschalter mit sichtbarem Text, Zustand bleibt nach dem Neuladen', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'light' });
  await page.goto(STUDYMATE_TEST_URL);
  const toggle = page.getByRole('button', { name: 'Dark mode' });
  await expect(toggle).toHaveAttribute('aria-pressed', 'false');
  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await expect(page.getByRole('button', { name: 'Dark mode' })).toHaveAttribute('aria-pressed', 'true');
});
