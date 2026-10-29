// Anmeldung im Browser: Link anfordern, Bestätigungsseite, Anmelden, Abmelden, Gast.
import { expect, test } from '@playwright/test';
import { STUDYMATE_TEST_URL } from '../playwright.config.js';
import { axeViolations, collectPageErrors, screenshotPath, settle, smallTapTargets, widthsFor, widthsWithOverflow } from './layout-checks.js';
import { lastSignInLink } from './outbox.js';

/**
 * Fordert über die Anmeldeseite einen Link an und gibt ihn zurück.
 * @param {import('@playwright/test').Page} page
 * @param {string} email
 */
async function requestLink(page, email) {
  await page.goto(`${STUDYMATE_TEST_URL}/login`);
  await page.getByRole('textbox', { name: 'School email' }).fill(email);
  await page.getByRole('button', { name: 'Send sign-in link' }).click();
  await expect(page.getByRole('status')).toContainText('Sign-in link created');
  const link = lastSignInLink(email);
  expect(link, 'Link in der Outbox').not.toBeNull();
  return /** @type {string} */ (link);
}

test('Anmelden über den Link: Bestätigungsseite, Token weg aus der Adresse, angemeldet, Abmelden', async ({ page }, testInfo) => {
  const errors = collectPageErrors(page);
  const email = `flow.${testInfo.project.name}@stu.gbchur.ch`;
  const link = await requestLink(page, email);

  await page.goto(link);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Sign in to StudyMate');
  expect(new URL(page.url()).hash, 'Token aus der Adresszeile entfernt').toBe('');
  await settle(page);
  await page.screenshot({ path: screenshotPath('studymate', `${testInfo.project.name}-confirm.png`) });

  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page).toHaveURL(`${STUDYMATE_TEST_URL}/`);
  const signOut = page.getByRole('button', { name: 'Sign out' });
  await expect(signOut).toBeVisible();
  await expect(page.getByText(email)).toHaveCount(1);
  await settle(page);
  await page.screenshot({ path: screenshotPath('studymate', `${testInfo.project.name}-signed-in.png`) });

  // Kopfzeile mit Konto: Layout und Tippziele auf allen Breiten
  expect(await widthsWithOverflow(page, widthsFor(testInfo.project.name)), 'Scrollleiste').toEqual([]);
  expect(await smallTapTargets(page), 'Tippziele unter 44 × 44 px').toEqual([]);
  expect(await axeViolations(page), 'axe').toEqual([]);

  await signOut.click();
  await expect(page.getByRole('link', { name: 'Sign in' })).toBeVisible();
  const session = await page.request.get(`${STUDYMATE_TEST_URL}/api/session`);
  expect((await session.json()).user).toBeNull();
  expect(errors, 'Konsolenfehler').toEqual([]);
});

test('Ein Link funktioniert nur einmal', async ({ page }, testInfo) => {
  const email = `once.${testInfo.project.name}@stu.gbchur.ch`;
  const link = await requestLink(page, email);
  await page.goto(link);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('button', { name: 'Sign out' })).toBeVisible();

  await page.goto(link);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('alert')).toContainText('This sign-in link has expired or was already used.');
  await expect(page.getByRole('link', { name: 'Request a new link' })).toBeVisible();
});

test('Bestätigungsseite ohne Token: klarer Hinweis, Knopf gesperrt', async ({ page }) => {
  await page.goto(`${STUDYMATE_TEST_URL}/login/confirm`);
  await expect(page.getByRole('alert')).toContainText('This page only works with the sign-in link from your email.');
  await expect(page.getByRole('button', { name: 'Sign in' })).toBeDisabled();
});

test('Gast: «Continue without signing in», dann im selben Browser anmelden', async ({ page }, testInfo) => {
  await page.goto(`${STUDYMATE_TEST_URL}/login`);
  await page.getByRole('link', { name: 'Continue without signing in' }).click();
  await expect(page).toHaveURL(`${STUDYMATE_TEST_URL}/`);
  let session = await (await page.request.get(`${STUDYMATE_TEST_URL}/api/session`)).json();
  expect(session.user).toEqual({ isGuest: true, email: null });
  if (testInfo.project.name === 'desktop') await expect(page.getByText('Guest', { exact: true })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Sign in' })).toBeVisible();

  const email = `guest.${testInfo.project.name}@stu.gbchur.ch`;
  const link = await requestLink(page, email);
  await page.goto(link);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('button', { name: 'Sign out' })).toBeVisible();
  session = await (await page.request.get(`${STUDYMATE_TEST_URL}/api/session`)).json();
  expect(session.user).toEqual({ isGuest: false, email });
});
