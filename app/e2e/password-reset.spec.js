// «Forgot your password?» im Browser: Link anfordern, ehrlicher Hinweis zur Entwicklung, neues
// Passwort setzen, Token weg aus der Adresszeile, andere Geräte abgemeldet, Link nur einmal.
import { expect, test } from '@playwright/test';
import { STUDYMATE_TEST_URL } from '../playwright.config.js';
import { collectPageErrors, screenshotPath, settle } from './layout-checks.js';
import { lastResetLink } from './outbox.js';

/**
 * Eindeutige Adresse für diesen Testlauf (Limit: 3 Links pro Adresse und 15 Minuten).
 * @param {import('@playwright/test').TestInfo} testInfo
 * @param {string} name
 */
function uniqueEmail(testInfo, name) {
  return `${name}.${testInfo.project.name}.${testInfo.repeatEachIndex}${testInfo.retry}.${Date.now().toString(36)}@example.ch`;
}

/**
 * Legt ein Konto mit Passwort an (eigener Request-Kontext: der Browser bleibt abgemeldet).
 * @param {import('@playwright/test').APIRequestContext} request
 * @param {string} email
 * @param {string} password
 */
async function createAccount(request, email, password) {
  const res = await request.post(`${STUDYMATE_TEST_URL}/api/auth/sign-up/email`, {
    headers: { Origin: STUDYMATE_TEST_URL, 'Content-Type': 'application/json' },
    data: JSON.stringify({ email, password, name: email.split('@')[0] }),
  });
  expect(res.status()).toBe(200);
}

test('Passwort vergessen: Link anfordern, neues Passwort setzen, damit anmelden; der Link gilt nur einmal', async ({ page, playwright }, testInfo) => {
  const errors = collectPageErrors(page);
  const email = uniqueEmail(testInfo, 'vergessen');
  const otherDevice = await playwright.request.newContext();
  await createAccount(otherDevice, email, 'altes-passwort');
  const otherSession = async () => (await (await otherDevice.get(`${STUDYMATE_TEST_URL}/api/session`)).json()).user;
  expect(await otherSession(), 'anderes Gerät angemeldet').toEqual({ isGuest: false, email });

  await page.goto(`${STUDYMATE_TEST_URL}/login`);
  await page.getByRole('link', { name: 'Forgot your password?' }).click();
  await expect(page).toHaveURL(`${STUDYMATE_TEST_URL}/login/forgot`);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Forgot your password?');
  await expect(page.getByRole('heading', { level: 1 })).toBeFocused();
  await expect(page.getByText('In this development build, no email is sent')).toBeVisible();

  const input = page.getByRole('textbox', { name: 'Email' });
  await input.fill('max@gmail');
  await page.getByRole('button', { name: 'Send link' }).click();
  await expect(page.locator('#email-error')).toHaveText('Check your address. It should look like firstname.lastname@school.ch.');
  await expect(input).toBeFocused();

  await input.fill(email);
  await page.getByRole('button', { name: 'Send link' }).click();
  const sent = page.locator('.forgot-body .status-box');
  await expect(sent).toContainText('Check the terminal');
  await expect(sent).toContainText(`If there's an account for ${email}`);
  await expect(sent).toContainText('The link works for 30 minutes.');
  await expect(sent).toBeFocused();
  await settle(page);
  await page.screenshot({ path: screenshotPath('studymate', `${testInfo.project.name}-login-forgot-sent.png`) });

  const link = lastResetLink(email);
  expect(link, 'Link in der Outbox').not.toBeNull();
  await page.goto(/** @type {string} */ (link));
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Choose a new password');
  expect(new URL(page.url()).hash, 'Token aus der Adresszeile entfernt').toBe('');
  expect(new URL(page.url()).pathname).toBe('/login/reset');

  const password = page.getByLabel('New password');
  await password.fill('kurz');
  await page.getByRole('button', { name: 'Save new password' }).click();
  await expect(page.locator('#password-error')).toHaveText('Use at least 8 characters.');
  await expect(password).toBeFocused();
  await expect(password).toHaveAttribute('aria-invalid', 'true');

  await password.fill('neues-passwort');
  await page.getByRole('button', { name: 'Save new password' }).click();
  const done = page.locator('.reset-body .status-box');
  await expect(done).toContainText('Your password has been changed.');
  await expect(done).toBeFocused();
  expect(await otherSession(), 'anderes Gerät abgemeldet').toBeNull();
  await settle(page);
  await page.screenshot({ path: screenshotPath('studymate', `${testInfo.project.name}-login-reset-done.png`) });

  await page.getByRole('link', { name: 'Sign in' }).last().click();
  await expect(page).toHaveURL(`${STUDYMATE_TEST_URL}/login`);
  await page.getByRole('textbox', { name: 'Email' }).fill(email);
  await page.getByLabel('Password', { exact: true }).fill('neues-passwort');
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(page).toHaveURL(`${STUDYMATE_TEST_URL}/`);
  await expect(page.locator('#notice-status')).toHaveText(`Signed in as ${email}.`);

  // Derselbe Link ein zweites Mal: abgelaufen, mit Weg zu einem neuen
  await page.goto(/** @type {string} */ (link));
  await page.getByLabel('New password').fill('drittes-passwort');
  await page.getByRole('button', { name: 'Save new password' }).click();
  await expect(page.getByRole('alert').filter({ hasText: 'This link has expired or was already used.' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Request a new link' })).toHaveAttribute('href', '/login/forgot');

  await otherDevice.dispose();
  // Erwartet: Der Browser meldet die Antwort 400 (Link schon benutzt)
  const expected = /status of 400 .*\/api\/auth\/reset-password/;
  expect(errors.filter((text) => !expected.test(text)), 'Konsolenfehler').toEqual([]);
});

test('Unbekannte Adresse: dieselbe Meldung wie bei einem Konto (verrät nichts)', async ({ page }, testInfo) => {
  const email = uniqueEmail(testInfo, 'unbekannt');
  await page.goto(`${STUDYMATE_TEST_URL}/login/forgot`);
  await page.getByRole('textbox', { name: 'Email' }).fill(email);
  await page.getByRole('button', { name: 'Send link' }).click();
  await expect(page.locator('.forgot-body .status-box')).toContainText(`If there's an account for ${email}`);
  expect(lastResetLink(email)).toBeNull();
});

test('Seite ohne Link: ehrlicher Hinweis und Weg zum Anfordern, kein Formular', async ({ page }) => {
  await page.goto(`${STUDYMATE_TEST_URL}/login/reset`);
  await expect(page.getByRole('alert').filter({ hasText: 'In this development build, the link appears in the terminal' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Request a link' })).toHaveAttribute('href', '/login/forgot');
  await expect(page.getByLabel('New password')).toHaveCount(0);
});

test('Anmeldeseite: «Forgot your password?» nur beim Anmelden, nicht beim Konto erstellen', async ({ page }) => {
  await page.goto(`${STUDYMATE_TEST_URL}/login`);
  const forgot = page.getByRole('link', { name: 'Forgot your password?' });
  await expect(forgot).toBeVisible();
  await page.getByRole('link', { name: 'Create an account' }).click();
  await expect(forgot).toBeHidden();
  await page.getByRole('link', { name: 'Sign in' }).last().click();
  await expect(forgot).toBeVisible();
});
