// Browser-Prüfung für StudyMate: jede Seite bei 375 px (Handy) und 1440 px, hell und dunkel.
import { expect, test } from '@playwright/test';
import { STUDYMATE_TEST_URL } from '../playwright.config.js';
import {
  WCAG_TEXT_SPACING, axeViolations, collectPageErrors, overlappingElements, screenshotPath, settle, smallTapTargets,
  tabThrough, unlabeledFields, widthsFor, widthsWithOverflow,
} from './layout-checks.js';

const PAGES = [
  { name: 'home', path: '/', status: 200, heading: "Hi, I'm Jack" },
  { name: 'login', path: '/login', status: 200, heading: 'Sign in' },
  { name: 'login-confirm', path: '/login/confirm', status: 200, heading: 'Sign in to StudyMate' },
  { name: 'login-forgot', path: '/login/forgot', status: 200, heading: 'Forgot your password?' },
  { name: 'login-reset', path: '/login/reset', status: 200, heading: 'Choose a new password' },
  { name: 'not-found', path: '/does-not-exist', status: 404, heading: 'Page not found.' },
  // Modulseiten ohne Session; die Variante mit Datumsfeld prüft module.spec.js
  { name: 'module', path: '/module/901', status: 200, heading: 'M901 - Testmodul Serverdienste einrichten' },
  { name: 'module-not-prepared', path: '/module/902', status: 200, heading: 'M902 - Testmodul ohne Beschreibung' },
  { name: 'module-not-in-pilot', path: '/module/903', status: 200, heading: 'M903 - Testmodul ausserhalb des Pilots' },
  { name: 'module-unknown', path: '/module/999', status: 200, heading: 'M999' },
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
        path: screenshotPath('studymate', `${testInfo.project.name}-${target.name}-${scheme}.png`),
        fullPage: true,
      });

      expect(await widthsWithOverflow(page, widthsFor(testInfo.project.name)), 'Breiten mit horizontaler Scrollleiste').toEqual([]);
      expect(await smallTapTargets(page), 'Tippziele unter 44 × 44 px').toEqual([]);
      expect(await page.locator('h1').count(), 'genau eine h1').toBe(1);
      expect(await axeViolations(page), 'axe').toEqual([]);
      const tab = await tabThrough(page);
      expect(tab.stops, 'erreichbare Elemente').toBeGreaterThan(0);
      expect(tab.invisible, 'Fokus ohne sichtbaren Rahmen').toEqual([]);
      expect(tab.obscured, 'Fokus unter der Kopfzeile').toEqual([]);
      expect(await unlabeledFields(page), 'Felder ohne Beschriftung').toEqual([]);
      expect(await overlappingElements(page), 'Überlappungen').toEqual([]);
      expect(errors, 'Konsolenfehler').toEqual([]);
    });
  }
}

test.describe('Modulsuche', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto(STUDYMATE_TEST_URL);
  });

  test('leere Eingabe: Fehlermeldung, aria-invalid, Fokus im Feld', async ({ page }, testInfo) => {
    await page.getByRole('button', { name: 'Look up' }).click();
    await expect(page.locator('#module-error')).toHaveText('Enter a module number, for example M123.');
    const input = page.getByRole('textbox', { name: 'Which module are you learning?' });
    await expect(input).toHaveAttribute('aria-invalid', 'true');
    await expect(input).toBeFocused();
    await page.screenshot({ path: screenshotPath('studymate', `${testInfo.project.name}-home-error.png`) });
  });

  for (const value of ['abc', '12', 'M 1234', 'M0']) {
    test(`ungültig «${value}»: Fehlermeldung`, async ({ page }) => {
      await page.getByRole('textbox', { name: 'Which module are you learning?' }).fill(value);
      await page.keyboard.press('Enter');
      await expect(page.locator('#module-error')).toHaveText('That is not a module number. Enter one like M123.');
    });
  }

  for (const [value, id] of [['m 123', '123'], ['123', '123'], [' 0117 ', '117'], ['M901', '901']]) {
    test(`gültig «${value}»: führt zur Modulseite M${id}, Fokus auf der Überschrift`, async ({ page }) => {
      await page.getByRole('textbox', { name: 'Which module are you learning?' }).fill(value);
      await page.getByRole('button', { name: 'Look up' }).click();
      await expect(page).toHaveURL(`${STUDYMATE_TEST_URL}/module/${id}`);
      const heading = page.getByRole('heading', { level: 1 });
      await expect(heading).not.toHaveText(/Looking up/);
      await expect(heading).toContainText(`M${id}`);
      await expect(heading).toBeFocused();
      await expect(page).toHaveTitle(`M${id} · StudyMate`);
    });
  }

  test('Tippen löscht eine alte Meldung', async ({ page }) => {
    const input = page.getByRole('textbox', { name: 'Which module are you learning?' });
    await page.getByRole('button', { name: 'Look up' }).click();
    await input.fill('M1');
    await expect(page.locator('#module-error')).toBeEmpty();
    await expect(input).not.toHaveAttribute('aria-invalid', 'true');
  });
});

test.describe('Anmeldung', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto(`${STUDYMATE_TEST_URL}/login`);
  });

  const cases = [
    ['', 'Enter your email address.'],
    ['max', 'Check your address. It should look like firstname.lastname@school.ch.'],
    ['max@gmail', 'Check your address. It should look like firstname.lastname@school.ch.'],
    ['max..muster@stu.gbchur.ch', 'Check your address. It should look like firstname.lastname@school.ch.'],
  ];
  for (const [value, message] of cases) {
    test(`«${value}»: Fehlermeldung, aria-invalid, Fokus im Feld, kein «Signed in»`, async ({ page }) => {
      const input = page.getByRole('textbox', { name: 'Email' });
      await input.fill(value);
      await page.getByLabel('Password').fill('richtig-langes-passwort');
      await page.getByRole('button', { name: 'Sign in', exact: true }).click();
      await expect(page.locator('#email-error')).toHaveText(message);
      await expect(input).toHaveAttribute('aria-invalid', 'true');
      await expect(input).toBeFocused();
      await expect(page.getByText(/signed in/i)).toHaveCount(0);
    });
  }

  test('Konto erstellen (jede Adresse), abmelden, mit Passwort wieder anmelden; falsches Passwort und zu kurzes Passwort', async ({ page }, testInfo) => {
    const errors = collectPageErrors(page);
    // Pro Lauf eindeutig; bewusst keine Schuladresse: Jede Adresse ist erlaubt
    const email = `konto.${testInfo.project.name}.${testInfo.repeatEachIndex}${testInfo.retry}.${Date.now().toString(36)}@example.ch`;
    const password = page.getByLabel('Password');
    await page.getByRole('link', { name: 'Create an account' }).click();
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Create an account');
    await expect(page.getByText('At least 8 characters.')).toBeVisible();
    await page.getByRole('textbox', { name: 'Email' }).fill(`  ${email.toUpperCase()} `);
    await password.fill('kurz');
    await page.getByRole('button', { name: 'Create account' }).click();
    await expect(page.locator('#password-error')).toHaveText('Use at least 8 characters.');
    await expect(password).toBeFocused();
    await settle(page);
    await page.screenshot({ path: screenshotPath('studymate', `${testInfo.project.name}-login-create.png`) });

    await password.fill('ein-gutes-passwort');
    await page.getByRole('button', { name: 'Create account' }).click();
    await expect(page).toHaveURL(`${STUDYMATE_TEST_URL}/`);
    await expect(page.locator('#notice-status')).toHaveText(`Signed in as ${email}.`);
    await page.getByRole('button', { name: 'Sign out' }).click();
    await expect(page.locator('#notice-status')).toHaveText("You're signed out.");

    await page.goto(`${STUDYMATE_TEST_URL}/login`);
    await page.getByRole('textbox', { name: 'Email' }).fill(email);
    await password.fill('falsches-passwort');
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
    await expect(page.locator('.login-status')).toHaveText('The email or the password is wrong.');

    await password.fill('ein-gutes-passwort');
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
    await expect(page).toHaveURL(`${STUDYMATE_TEST_URL}/`);
    await expect(page.locator('#notice-status')).toHaveText(`Signed in as ${email}.`);

    // Zweites Konto mit derselben Adresse: freundlicher Hinweis
    await page.getByRole('button', { name: 'Sign out' }).click();
    await page.goto(`${STUDYMATE_TEST_URL}/login`);
    await page.getByRole('link', { name: 'Create an account' }).click();
    await page.getByRole('textbox', { name: 'Email' }).fill(email);
    await password.fill('noch-ein-passwort');
    await page.getByRole('button', { name: 'Create account' }).click();
    await expect(page.locator('#email-error')).toHaveText('There is already an account for this address. Sign in instead.');
    // Erwartet: Der Browser meldet die Antworten 401 (falsches Passwort) und 422 (Adresse vergeben)
    const expected = /status of (401|422) .*\/api\/auth\/sign-(in|up)\/email/;
    expect(errors.filter((text) => !expected.test(text)), 'Konsolenfehler').toEqual([]);
  });

  test('«Continue without signing in» führt zur Startseite', async ({ page }) => {
    await page.getByRole('link', { name: 'Continue without signing in' }).click();
    await expect(page).toHaveURL(`${STUDYMATE_TEST_URL}/`);
    await expect(page.getByRole('heading', { level: 1 })).toBeFocused();
  });

  test('Kopfzeile: «Sign in» ist als aktuelle Seite markiert', async ({ page }) => {
    await expect(page.getByRole('link', { name: 'Sign in' })).toHaveAttribute('aria-current', 'page');
  });
});

test('Kopfzeile: «Sign in» führt zur Anmeldung', async ({ page }) => {
  await page.goto(STUDYMATE_TEST_URL);
  await page.getByRole('link', { name: 'Sign in' }).click();
  await expect(page).toHaveURL(`${STUDYMATE_TEST_URL}/login`);
  await expect(page).toHaveTitle('Sign in · StudyMate');
  await expect(page.getByRole('heading', { level: 1 })).toBeFocused();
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

// WCAG 1.4.12: Mit grösseren Textabständen darf nichts überlappen oder seitlich scrollen.
// Die Testseite braucht dafür einen Inline-Stil, den die CSP sonst verbietet.
test.describe('Textabstände (WCAG 1.4.12)', () => {
  test.use({ bypassCSP: true });

  for (const target of PAGES) {
    test(`«${target.name}»: keine Überlappung, keine Scrollleiste`, async ({ page }, testInfo) => {
      await page.goto(`${STUDYMATE_TEST_URL}${target.path}`);
      await expect(page.getByRole('heading', { level: 1 })).toHaveText(target.heading);
      await page.addStyleTag({ content: WCAG_TEXT_SPACING });
      const widths = testInfo.project.name === 'phone' ? [320, 360, 375, 414, 420, 480] : [768, 1024, 1440];
      /** @type {string[]} */
      const problems = [];
      for (const width of widths) {
        await page.setViewportSize({ width, height: 900 });
        for (const overlap of await overlappingElements(page)) problems.push(`${width} px: ${overlap}`);
      }
      expect(problems, 'Überlappungen').toEqual([]);
      expect(await widthsWithOverflow(page, widths), 'Scrollleiste').toEqual([]);
    });
  }
});
