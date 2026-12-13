// Anmeldung im Browser: Link anfordern, Bestätigungsseite mit Adresse, Anmelden, Abmelden, Gast,
// zweiter Tab, Fehlerfälle. Adressen sind pro Lauf eindeutig (Limit: 3 Links pro Adresse und
// 15 Minuten), damit sich die Tests wiederholen lassen.
import { expect, test } from '@playwright/test';
import { STUDYMATE_TEST_URL } from '../playwright.config.js';
import { axeViolations, collectPageErrors, screenshotPath, settle, smallTapTargets, widthsFor, widthsWithOverflow } from './layout-checks.js';
import { lastSignInLink } from './outbox.js';

const TITLE_901 = 'M901 - Testmodul Serverdienste einrichten';

/**
 * Eindeutige Schuladresse für diesen Testlauf.
 * @param {import('@playwright/test').TestInfo} testInfo
 * @param {string} name
 */
function uniqueEmail(testInfo, name) {
  return `${name}.${testInfo.project.name}.${testInfo.repeatEachIndex}${testInfo.retry}.${Date.now().toString(36)}@stu.gbchur.ch`;
}

/**
 * Fordert einen Link an und gibt ihn zurück.
 * @param {import('@playwright/test').Page} page
 * @param {string} email
 */
async function requestLink(page, email) {
  // Die Anmeldeseite fordert keine Links mehr an (Passwort); die Bestätigungsseite gibt es weiter
  const sent = await page.request.post(`${STUDYMATE_TEST_URL}/api/auth/sign-in/magic-link`, {
    headers: { Origin: STUDYMATE_TEST_URL, 'Content-Type': 'application/json' }, data: JSON.stringify({ email }),
  });
  expect(sent.status()).toBe(200);
  const link = lastSignInLink(email);
  expect(link, 'Link in der Outbox').not.toBeNull();
  return /** @type {string} */ (link);
}

/**
 * Meldet den Browser mit einer neuen Adresse an.
 * @param {import('@playwright/test').Page} page
 * @param {string} email
 */
async function signIn(page, email) {
  await page.goto(await requestLink(page, email));
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('button', { name: 'Sign out' })).toBeVisible();
}

/** @param {import('@playwright/test').Page} page */
async function sessionUser(page) {
  return (await (await page.request.get(`${STUDYMATE_TEST_URL}/api/session`)).json()).user;
}

test('Anmelden: Adresse vor dem Klick sichtbar, Token weg aus der Adresse, Meldung, Abmelden', async ({ page }, testInfo) => {
  const errors = collectPageErrors(page);
  const email = uniqueEmail(testInfo, 'flow');
  const link = await requestLink(page, email);

  await page.goto(link);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Sign in to StudyMate');
  await expect(page.getByText(`You're about to sign in as ${email} on this device.`)).toBeVisible();
  expect(new URL(page.url()).hash, 'Token aus der Adresszeile entfernt').toBe('');
  await settle(page);
  await page.screenshot({ path: screenshotPath('studymate', `${testInfo.project.name}-confirm.png`) });
  expect(await axeViolations(page), 'axe Bestätigungsseite').toEqual([]);

  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page).toHaveURL(`${STUDYMATE_TEST_URL}/`);
  await expect(page.locator('#notice-status')).toHaveText(`Signed in as ${email}.`);
  const signOut = page.getByRole('button', { name: 'Sign out' });
  await expect(signOut).toBeVisible();
  expect(await sessionUser(page)).toEqual({ isGuest: false, email });
  await settle(page);
  await page.screenshot({ path: screenshotPath('studymate', `${testInfo.project.name}-signed-in.png`) });

  // Kopfzeile mit Konto und Meldung: Layout und Tippziele auf allen Breiten
  expect(await widthsWithOverflow(page, widthsFor(testInfo.project.name)), 'Scrollleiste').toEqual([]);
  if (testInfo.project.name === 'phone') {
    // Mit Kürzel, Adresse und «Sign out» bleibt die Kopfzeile einzeilig: Sie springt nicht, wenn der
    // Status geladen ist (alle Breiten und Zustände prüft account.spec.js)
    /** @type {string[]} */
    const tall = [];
    for (const width of [318, 320, 325, 359, 360, 375, 399, 400, 401, 419, 424, 429, 430, 431]) {
      await page.setViewportSize({ width, height: 812 });
      const height = await page.locator('.topbar').evaluate((bar) => bar.getBoundingClientRect().height);
      if (height > 70) tall.push(`${width} px: ${Math.round(height)} px`);
    }
    await page.setViewportSize({ width: 375, height: 812 });
    expect(tall, 'zweizeilige Kopfzeile').toEqual([]);
  }
  expect(await smallTapTargets(page), 'Tippziele unter 44 × 44 px').toEqual([]);
  expect(await axeViolations(page), 'axe').toEqual([]);

  await signOut.click();
  await expect(page.getByRole('link', { name: 'Sign in' })).toBeVisible();
  await expect(page.locator('#notice-status')).toHaveText("You're signed out.");
  expect(await sessionUser(page)).toBeNull();
  expect(errors, 'Konsolenfehler').toEqual([]);
});

test('Ein Link funktioniert nur einmal: beim zweiten Öffnen gleich der Hinweis, kein «Sign in»', async ({ page }, testInfo) => {
  const errors = collectPageErrors(page);
  const email = uniqueEmail(testInfo, 'once');
  const link = await requestLink(page, email);
  await page.goto(link);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('button', { name: 'Sign out' })).toBeVisible();

  await page.goto(link);
  await expect(page.getByText('This sign-in link has expired or was already used.')).toBeVisible();
  await expect(page.getByRole('link', { name: 'Go to sign in' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Sign in' })).toHaveCount(0);
  expect(errors, 'Konsolenfehler').toEqual([]);
});

test('Bestätigungsseite ohne Token: Hinweis passend zur Entwicklung, kein nutzloser Knopf', async ({ page }) => {
  await page.goto(`${STUDYMATE_TEST_URL}/login/confirm`);
  await expect(page.getByRole('alert').filter({ hasText: 'This page only works with a sign-in link.' }))
    .toContainText('In this development build, the link appears in the terminal where StudyMate is running.');
  await expect(page.getByRole('link', { name: 'Go to sign in' })).toHaveAttribute('href', '/login');
  await expect(page.getByRole('button', { name: 'Sign in' })).toHaveCount(0);
});

test('Angemeldet: Anmelde- und Bestätigungsseite sagen es, statt ein Formular zu zeigen', async ({ page }, testInfo) => {
  const email = uniqueEmail(testInfo, 'already');
  await signIn(page, email);

  await page.goto(`${STUDYMATE_TEST_URL}/login`);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText("You're already signed in");
  await expect(page.getByText(`You're signed in as ${email}.`)).toBeVisible();
  await expect(page.getByRole('textbox', { name: 'Email' })).toHaveCount(0);
  await expect(page.getByRole('link', { name: 'Continue without signing in' })).toHaveCount(0);

  await page.goto(`${STUDYMATE_TEST_URL}/login/confirm`);
  await expect(page.getByText(`You're already signed in as ${email}.`)).toBeVisible();
  await page.getByRole('link', { name: 'Go to the start page' }).click();
  await expect(page).toHaveURL(`${STUDYMATE_TEST_URL}/`);
});

test('Gast: «Continue without signing in», Hinweise für Gäste, dann im selben Browser anmelden', async ({ page }, testInfo) => {
  await page.goto(`${STUDYMATE_TEST_URL}/login`);
  await page.getByRole('link', { name: 'Continue without signing in' }).click();
  await expect(page).toHaveURL(`${STUDYMATE_TEST_URL}/`);
  await expect(page.locator('#notice-status')).toHaveText("You're using StudyMate as a guest.");
  expect(await sessionUser(page)).toEqual({ isGuest: true, email: null });
  // «Guest» auch auf dem Handy sichtbar
  await expect(page.getByRole('button', { name: 'Guest', exact: true })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Sign in' })).toBeVisible();

  // Anmeldeseite für Gäste: Hinweis, kein zweites «Continue without signing in»
  await page.goto(`${STUDYMATE_TEST_URL}/login`);
  await expect(page.getByText('what you saved as a guest is added to your account.')).toBeVisible();
  await expect(page.getByRole('link', { name: 'Continue without signing in' })).toHaveCount(0);

  const email = uniqueEmail(testInfo, 'guest');
  await page.goto(await requestLink(page, email));
  await expect(page.getByText("What you saved as a guest is added to this account. If both have a test date for the same module, the account's date stays.")).toBeVisible();
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('button', { name: 'Sign out' })).toBeVisible();
  expect(await sessionUser(page)).toEqual({ isGuest: false, email });
});

test('Zweiter Tab: Abmelden in einem Tab räumt den anderen sofort auf', async ({ page, context }, testInfo) => {
  await signIn(page, uniqueEmail(testInfo, 'tabs'));
  const other = await context.newPage();
  await other.goto(`${STUDYMATE_TEST_URL}/module/901`);
  await expect(other.getByRole('heading', { level: 1 })).toHaveText(TITLE_901);
  await expect(other.getByLabel('Date of your next test in M901')).toBeVisible();
  await expect(other.getByRole('button', { name: 'Sign out' })).toBeVisible();

  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(page.locator('#notice-status')).toHaveText("You're signed out.");

  await expect(other.locator('#account').getByRole('link', { name: 'Sign in' })).toBeVisible();
  await expect(other.locator('#notice-status')).toHaveText("You're signed out.");
  await expect(other.getByRole('heading', { level: 1 })).toHaveText(TITLE_901);
  await expect(other.getByLabel('Date of your next test in M901')).toHaveCount(0);
  await expect(other.getByRole('region', { name: 'Next test' })).toContainText('Sign in or continue as a guest');
});

test('Abmelden scheitert (offline): Meldung, man bleibt angemeldet, Fokus bleibt auf dem Knopf', async ({ page }, testInfo) => {
  const email = uniqueEmail(testInfo, 'signout-offline');
  await signIn(page, email);
  await page.route('**/api/auth/sign-out', (route) => route.abort('internetdisconnected'));
  const signOut = page.getByRole('button', { name: 'Sign out' });
  await signOut.click();
  await expect(page.locator('#notice-alert')).toHaveText("Signing out didn't work. Check your connection and try again.");
  await expect(signOut).not.toHaveAttribute('aria-disabled', 'true');
  await expect(signOut).toBeFocused();
  await page.unroute('**/api/auth/sign-out');
  expect(await sessionUser(page)).toEqual({ isGuest: false, email });
  await settle(page);
  await page.screenshot({ path: screenshotPath('studymate', `${testInfo.project.name}-signout-failed.png`) });
});

test('Bestätigungsseite: Netz weg beim Einlösen, der Link gilt weiter, der zweite Versuch klappt', async ({ page }, testInfo) => {
  const email = uniqueEmail(testInfo, 'confirm-offline');
  await page.goto(await requestLink(page, email));
  await expect(page.getByText(`You're about to sign in as ${email} on this device.`)).toBeVisible();

  await page.route('**/api/auth/magic-link/verify**', (route) => route.abort('internetdisconnected'));
  const button = page.getByRole('button', { name: 'Sign in' });
  await button.click();
  await expect(page.locator('.login-status')).toHaveText("StudyMate can't be reached. Check your connection and try again.");
  await expect(button).not.toHaveAttribute('aria-disabled', 'true');
  await expect(button).toBeFocused();
  await expect(page.getByRole('link', { name: 'Go to sign in' })).toHaveCount(0);

  await page.unroute('**/api/auth/magic-link/verify**');
  await button.click();
  await expect(page).toHaveURL(`${STUDYMATE_TEST_URL}/`);
  await expect(page.locator('#notice-status')).toHaveText(`Signed in as ${email}.`);
});

test('Direkter Aufruf der Einlöse-Adresse (wie durch eine fremde Seite) meldet nicht an; der Link gilt weiter', async ({ page }, testInfo) => {
  const email = uniqueEmail(testInfo, 'direct');
  const link = await requestLink(page, email);
  const token = new URLSearchParams(new URL(link).hash.slice(1)).get('token') ?? '';
  const response = await page.goto(`${STUDYMATE_TEST_URL}/api/auth/magic-link/verify?token=${encodeURIComponent(token)}&callbackURL=%2F`);
  expect(response?.status()).toBe(403);
  expect(await sessionUser(page)).toBeNull();

  await page.goto(link);
  await expect(page.getByText(`You're about to sign in as ${email} on this device.`)).toBeVisible();
});

test('Bestätigungsseite: Abmelden im anderen Tab – die Seite zeigt den Link weiter richtig, nichts Veraltetes', async ({ page, context, browser }, testInfo) => {
  const accountY = uniqueEmail(testInfo, 'stale-y');
  await signIn(page, accountY);
  // Link für X aus einem anderen Browser anfordern (in diesem ist Y angemeldet)
  const elsewhere = await browser.newContext();
  const accountX = uniqueEmail(testInfo, 'stale-x');
  const link = await requestLink(await elsewhere.newPage(), accountX);
  await elsewhere.close();

  const confirmTab = await context.newPage();
  await confirmTab.goto(link);
  await expect(confirmTab.getByText(`You're about to sign in as ${accountX} on this device.`)).toBeVisible();
  await expect(confirmTab.getByText(`You're currently signed in as ${accountY}.`)).toBeVisible();

  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(confirmTab.locator('#notice-status')).toHaveText("You're signed out.");
  await expect(confirmTab.getByText(`You're about to sign in as ${accountX} on this device.`)).toBeVisible();
  await expect(confirmTab.getByText(/currently signed in|already signed in|only works with a sign-in link/)).toHaveCount(0);
  await confirmTab.getByRole('button', { name: 'Sign in' }).click();
  await expect(confirmTab.locator('#notice-status')).toHaveText(`Signed in as ${accountX}.`);
});

test('Bestätigungsseite: Zurück und ein neu eingefügter Link funktionieren', async ({ page, browser }, testInfo) => {
  const first = uniqueEmail(testInfo, 'back');
  const link = await requestLink(page, first);
  await page.goto(link);
  await expect(page.getByText(`You're about to sign in as ${first} on this device.`)).toBeVisible();
  await page.getByRole('link', { name: 'StudyMate home' }).click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Learn smarter for your IT modules.');
  await page.goBack();
  await expect(page.getByText(`You're about to sign in as ${first} on this device.`)).toBeVisible();

  // Neuen Link in die Adresszeile der offenen Seite einfügen (nur die Sprungmarke ändert sich)
  const elsewhere = await browser.newContext();
  const second = uniqueEmail(testInfo, 'pasted');
  const secondLink = await requestLink(await elsewhere.newPage(), second);
  await elsewhere.close();
  await page.goto(secondLink);
  await expect(page.getByText(`You're about to sign in as ${second} on this device.`)).toBeVisible();
  expect(new URL(page.url()).hash, 'Token aus der Adresszeile entfernt').toBe('');
});

test('Bestätigungsseite: Antwort geht nach dem Einlösen verloren – trotzdem angemeldet, keine Fehlermeldung', async ({ page }, testInfo) => {
  const email = uniqueEmail(testInfo, 'lost-answer');
  await page.goto(await requestLink(page, email));
  await expect(page.getByText(`You're about to sign in as ${email} on this device.`)).toBeVisible();
  await page.route('**/api/auth/magic-link/verify**', async (route) => {
    await route.fetch();
    await route.abort('internetdisconnected');
  });
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page).toHaveURL(`${STUDYMATE_TEST_URL}/`);
  await expect(page.locator('#notice-status')).toHaveText(`Signed in as ${email}.`);
});

test('«Continue without signing in» bei Limit (429): passende Meldung statt «offline»', async ({ page }) => {
  await page.goto(`${STUDYMATE_TEST_URL}/login`);
  await page.route('**/api/auth/sign-in/anonymous', (route) => route.fulfill({
    status: 429, contentType: 'application/json', body: JSON.stringify({ code: 'TOO_MANY_REQUESTS' }),
  }));
  await page.getByRole('link', { name: 'Continue without signing in' }).click();
  await expect(page.locator('#guest-error')).toHaveText('There are too many sign-in requests right now. Wait a minute, then try again.');
  await expect(page).toHaveURL(`${STUDYMATE_TEST_URL}/login`);
});

test('Kopfzeile: Scheitert der erste Statusabruf, bleibt sie leer und füllt sich, sobald das Netz zurück ist', async ({ page }) => {
  let failing = true;
  await page.route('**/api/session', (route) => (failing ? route.abort('internetdisconnected') : route.continue()));
  await page.goto(STUDYMATE_TEST_URL);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Learn smarter for your IT modules.');
  await expect(page.locator('#account')).toBeEmpty();
  failing = false;
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await expect(page.locator('#account').getByRole('link', { name: 'Sign in' })).toBeVisible();
});

test('Bestätigungsseite: «Try again» per Tastatur nach einem Netzfehler, der Fokus landet auf der Adresse', async ({ page }, testInfo) => {
  const email = uniqueEmail(testInfo, 'retry-focus');
  const link = await requestLink(page, email);
  let fail = true;
  await page.route('**/api/sign-in-link', (route) => (fail ? route.abort('internetdisconnected') : route.continue()));
  await page.goto(link);
  const retry = page.getByRole('button', { name: 'Try again' });
  await expect(retry).toBeVisible();
  fail = false;
  await retry.focus();
  await page.keyboard.press('Enter');
  const intro = page.getByText(`You're about to sign in as ${email} on this device.`);
  await expect(intro).toBeVisible();
  await expect(intro).toBeFocused();
});

test('Angemeldet, Status noch unterwegs: Absenden auf /login meldet nicht neu an, sondern sagt «already signed in»', async ({ page }, testInfo) => {
  const email = uniqueEmail(testInfo, 'slow-status');
  await signIn(page, email);
  await page.route('**/api/session', async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 1500));
    await route.continue().catch(() => {});
  });
  await page.goto(`${STUDYMATE_TEST_URL}/login`);
  const typed = uniqueEmail(testInfo, 'not-sent');
  await page.getByRole('textbox', { name: 'Email' }).fill(typed);
  await page.getByLabel('Password').fill('richtig-langes-passwort');
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText("You're already signed in");
  expect((await sessionUser(page))?.email, 'weiterhin dasselbe Konto').toBe(email);
});

test('Kopfzeile: Tab wird wieder sichtbar, niemand hat gewechselt – der Fokus bleibt auf «Sign out»', async ({ page }, testInfo) => {
  await signIn(page, uniqueEmail(testInfo, 'visible'));
  const signOut = page.getByRole('button', { name: 'Sign out' });
  await signOut.focus();
  const sessionCall = page.waitForResponse('**/api/session');
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await sessionCall;
  await page.waitForTimeout(100);
  await expect(signOut).toBeFocused();
});

test('Statusabruf scheitert beim Start: Der spätere Erfolg lässt Eingabe und Fokus stehen', async ({ page }) => {
  let failing = true;
  await page.route('**/api/session', (route) => (failing ? route.abort('internetdisconnected') : route.continue()));
  await page.goto(STUDYMATE_TEST_URL);
  const input = page.getByRole('textbox', { name: 'Module number' });
  await input.fill('M90');
  await input.focus();
  failing = false;
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await expect(page.locator('#account').getByRole('link', { name: 'Sign in' })).toBeVisible();
  await expect(input).toHaveValue('M90');
  await expect(input).toBeFocused();
});

test('Abmelden im anderen Tab, Fokus im Datumsfeld: Die Seite zeichnet neu, Fokus auf der Überschrift, kein Sprung nach oben', async ({ page, context }, testInfo) => {
  await signIn(page, uniqueEmail(testInfo, 'focus-tab'));
  const other = await context.newPage();
  await other.setViewportSize({ width: 375, height: 500 });
  await other.goto(`${STUDYMATE_TEST_URL}/module/901`);
  const dateInput = other.getByLabel('Date of your next test in M901');
  await dateInput.focus();
  const scrolled = await other.evaluate(() => window.scrollY);
  expect(scrolled, 'Datumsfeld liegt weiter unten').toBeGreaterThan(0);

  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(other.getByRole('region', { name: 'Next test' })).toContainText('Sign in or continue as a guest');
  await expect(other.getByRole('heading', { level: 1 })).toBeFocused();
  expect(await other.evaluate(() => window.scrollY), 'Scrollposition bleibt').toBeGreaterThan(0);
});

test('«Continue without signing in», dann gleich Zurück: Die Modulseite kennt danach den Gast', async ({ page }) => {
  await page.goto(`${STUDYMATE_TEST_URL}/module/901`);
  await expect(page.getByRole('region', { name: 'Next test' })).toContainText('Sign in or continue as a guest');
  await page.locator('#account').getByRole('link', { name: 'Sign in' }).click();
  /** @type {() => void} */
  let release = () => {};
  const gate = new Promise((resolve) => {
    release = () => resolve(undefined);
  });
  await page.route('**/api/auth/sign-in/anonymous', async (route) => {
    await gate;
    await route.continue().catch(() => {});
  });
  await page.getByRole('link', { name: 'Continue without signing in' }).click();
  await page.goBack();
  await expect(page).toHaveURL(`${STUDYMATE_TEST_URL}/module/901`);
  release();
  await expect(page.getByLabel('Date of your next test in M901')).toBeVisible();
  await expect(page).toHaveURL(`${STUDYMATE_TEST_URL}/module/901`);
  await expect(page.getByText('Guest', { exact: true })).toBeAttached();
});
