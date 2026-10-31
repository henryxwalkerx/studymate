// Anmeldestatus in der Kopfzeile und «Leave guest mode»: Der Status ist auf allen Breiten sichtbar,
// die Kopfzeile bleibt in allen Zuständen ab 318 px einzeilig, der aufklappbare Bereich lässt sich
// mit Maus und Tastatur bedienen (Tab, Enter, Escape, Klick daneben), und «Leave guest mode» beendet
// den Gast wirklich. Hell und dunkel, Handy (375 px) und Desktop (1440 px).
import { expect, test } from '@playwright/test';
import { STUDYMATE_TEST_URL } from '../playwright.config.js';
import {
  axeViolations, collectPageErrors, overlappingElements, screenshotPath, settle, smallTapTargets, tabThrough, widthsFor,
  widthsWithOverflow,
} from './layout-checks.js';
import { lastSignInLink } from './outbox.js';

const SESSION_COOKIE = 'better-auth.session_token';
const JSON_HEADERS = { Origin: STUDYMATE_TEST_URL, 'Content-Type': 'application/json' };
const GUEST_TEXT = "You're using StudyMate as a guest. What you save is only available in this browser, as long as you open "
  + "StudyMate at least once a week. If you sign in here, it's added to your account.";
const CONFIRM_TEXT = 'Leave guest mode? This permanently deletes your modules, test dates and practice progress in this browser.';
const SCHEMES = /** @type {const} */ (['light', 'dark']);

/**
 * Eindeutige Schuladresse vorname.nachname… für diesen Lauf (höchstens 3 Links pro Adresse und
 * 15 Minuten). Das Kürzel ist der erste Buchstabe von first und last.
 * @param {import('@playwright/test').TestInfo} testInfo
 * @param {string} first
 * @param {string} last
 */
function schoolEmail(testInfo, first, last) {
  return `${first}.${last}${testInfo.project.name}${testInfo.repeatEachIndex}${testInfo.retry}${Date.now().toString(36)}@stu.gbchur.ch`;
}

/**
 * Macht den Browser zum Gast (wie «Continue without signing in»).
 * @param {import('@playwright/test').Page} page
 */
async function becomeGuest(page) {
  const res = await page.request.post(`${STUDYMATE_TEST_URL}/api/auth/sign-in/anonymous`, { headers: JSON_HEADERS, data: '{}' });
  expect(res.status(), 'Gast angelegt').toBe(200);
}

/**
 * Meldet den Browser an: Link anfordern und so einlösen wie die Bestätigungsseite.
 * @param {import('@playwright/test').Page} page
 * @param {string} email
 */
async function signInAs(page, email) {
  const sent = await page.request.post(`${STUDYMATE_TEST_URL}/api/auth/sign-in/magic-link`, { headers: JSON_HEADERS, data: JSON.stringify({ email }) });
  expect(sent.status(), 'Link angefordert').toBe(200);
  const token = new URLSearchParams(new URL(lastSignInLink(email) ?? STUDYMATE_TEST_URL).hash.slice(1)).get('token') ?? '';
  const params = new URLSearchParams({ token, callbackURL: '/login/confirm?signed-in=1', errorCallbackURL: '/login/confirm' });
  const verified = await page.request.get(`${STUDYMATE_TEST_URL}/api/auth/magic-link/verify?${params}`, {
    headers: { 'X-StudyMate-Confirm': '1' }, maxRedirects: 0,
  });
  expect(verified.status(), 'Link eingelöst').toBe(302);
}

/** @param {import('@playwright/test').Page} page */
async function sessionUser(page) {
  return (await (await page.request.get(`${STUDYMATE_TEST_URL}/api/session`)).json()).user;
}

/**
 * Breiten, bei denen die Kopfzeile mehr als eine Zeile braucht (eine Zeile: 64 px und Rand).
 * @param {import('@playwright/test').Page} page
 * @param {number[]} widths
 */
async function tallHeaderWidths(page, widths) {
  const original = page.viewportSize() ?? { width: 375, height: 812 };
  /** @type {string[]} */
  const tall = [];
  for (const width of widths) {
    await page.setViewportSize({ width, height: original.height });
    const height = await page.locator('.topbar').evaluate((bar) => bar.getBoundingClientRect().height);
    if (height > 70) tall.push(`${width} px: ${Math.round(height)} px`);
  }
  await page.setViewportSize(original);
  return tall;
}

/**
 * Breiten, bei denen der aufgeklappte Bereich seitlich aus dem Bild ragt.
 * @param {import('@playwright/test').Page} page
 * @param {number[]} widths
 */
async function panelOutside(page, widths) {
  const original = page.viewportSize() ?? { width: 375, height: 812 };
  /** @type {string[]} */
  const outside = [];
  for (const width of widths) {
    await page.setViewportSize({ width, height: original.height });
    const box = await page.locator('#account-panel').boundingBox();
    if (!box || box.x < 0 || box.x + box.width > width) outside.push(`${width} px`);
  }
  await page.setViewportSize(original);
  return outside;
}

/** Breiten der Prüfung: Handy ab 318 px, Desktop ab 720 px @param {import('@playwright/test').TestInfo} testInfo */
const sweep = (testInfo) => (testInfo.project.name === 'phone' ? [318, 319, ...widthsFor('phone')] : widthsFor('desktop'));

/**
 * Hat das fokussierte Element einen sichtbaren Fokusrahmen (:focus-visible, mindestens 2 px)?
 * @param {import('@playwright/test').Page} page
 */
function focusRingVisible(page) {
  return page.evaluate(() => {
    const el = document.activeElement;
    if (!el || el === document.body) return false;
    const style = getComputedStyle(el);
    return el.matches(':focus-visible') && style.outlineStyle !== 'none' && parseFloat(style.outlineWidth) >= 2;
  });
}

/**
 * Breite, mit der ein Element zu sehen ist (nur für Screenreader: höchstens 1 px).
 * @param {import('@playwright/test').Locator} locator
 */
async function shownWidth(locator) {
  return (await locator.boundingBox())?.width ?? 0;
}

for (const state of /** @type {const} */ (['signed-out', 'guest', 'account'])) {
  test(`Kopfzeile «${state}»: Status sichtbar, einzeilig ab 318 px, keine Scrollleiste, Tippziele, Fokus, axe hell und dunkel`, async ({ page }, testInfo) => {
    const errors = collectPageErrors(page);
    const email = schoolEmail(testInfo, 'max', 'muster');
    if (state === 'guest') await becomeGuest(page);
    if (state === 'account') await signInAs(page, email);
    await page.goto(STUDYMATE_TEST_URL);

    const account = page.locator('#account');
    if (state === 'signed-out') {
      await expect(account.getByRole('link', { name: 'Sign in' })).toBeVisible();
      await expect(account.getByRole('button')).toHaveCount(0);
    } else if (state === 'guest') {
      await expect(account.getByRole('button', { name: 'Guest', exact: true })).toBeVisible();
      await expect(account.getByRole('link', { name: 'Sign in' })).toBeVisible();
    } else {
      const toggle = account.getByRole('button', { name: `Signed in as ${email}` });
      await expect(toggle).toBeVisible();
      await expect(toggle.locator('.account-avatar')).toHaveText('MM');
      // Sichtbares Kürzel steht im Namen (WCAG 2.5.3), die Adresse für Screenreader dahinter
      await expect(toggle).toHaveAccessibleName(`MM signed in as ${email}`);
      await expect(account.getByRole('button', { name: 'Sign out' })).toBeVisible();
    }
    await expect(page.getByRole('button', { name: 'Dark mode' })).toBeVisible();

    expect(await tallHeaderWidths(page, sweep(testInfo)), 'zweizeilige Kopfzeile').toEqual([]);
    expect(await widthsWithOverflow(page, sweep(testInfo)), 'Scrollleiste').toEqual([]);

    if (testInfo.project.name === 'phone') {
      // Der Status ist schon bei 320 px zu sehen: «Guest» ganz, beim Konto das Kürzel
      await page.setViewportSize({ width: 320, height: 812 });
      if (state === 'guest') expect(await shownWidth(account.getByRole('button', { name: 'Guest', exact: true }))).toBeGreaterThanOrEqual(44);
      if (state === 'account') {
        expect(await shownWidth(account.locator('.account-avatar'))).toBeGreaterThan(20);
        expect(await shownWidth(account.locator('.account-email')), 'Adresse bei 320 px nur für Screenreader').toBeLessThanOrEqual(1);
        await page.setViewportSize({ width: 430, height: 812 });
        expect(await shownWidth(account.locator('.account-email')), 'Adresse ab 400 px sichtbar').toBeGreaterThan(60);
      }
      // Umschalter auf dem Handy nur als Symbol (Name «Dark mode» bleibt)
      expect(await shownWidth(page.locator('.theme-toggle-label'))).toBeLessThanOrEqual(1);
      await page.setViewportSize({ width: 375, height: 812 });
    } else {
      expect(await shownWidth(page.locator('.theme-toggle-label')), '«Dark mode» auf dem Desktop als Text').toBeGreaterThan(40);
      if (state === 'account') expect(await shownWidth(account.locator('.account-email')), 'Adresse auf dem Desktop').toBeGreaterThan(150);
    }

    for (const scheme of SCHEMES) {
      await page.emulateMedia({ colorScheme: scheme });
      await settle(page);
      await page.screenshot({ path: screenshotPath('account', `${testInfo.project.name}-header-${state}-${scheme}.png`) });
      expect(await axeViolations(page), `axe ${scheme}`).toEqual([]);
      const tab = await tabThrough(page);
      expect(tab.invisible, `Fokus ohne sichtbaren Rahmen (${scheme})`).toEqual([]);
    }
    expect(await smallTapTargets(page), 'Tippziele unter 44 × 44 px').toEqual([]);
    expect(await overlappingElements(page), 'Überlappungen').toEqual([]);
    expect(errors, 'Konsolenfehler').toEqual([]);
  });
}

test('«Guest» per Tastatur: Tab, Enter klappt auf, Tab in den Bereich, Escape schliesst und gibt den Fokus zurück', async ({ page }, testInfo) => {
  const errors = collectPageErrors(page);
  await becomeGuest(page);
  await page.goto(STUDYMATE_TEST_URL);
  const toggle = page.getByRole('button', { name: 'Guest', exact: true });
  const panel = page.locator('#account-panel');
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  await expect(toggle).toHaveAttribute('aria-controls', 'account-panel');
  await expect(panel).toBeHidden();
  await expect(page.getByRole('menu')).toHaveCount(0);

  await page.getByRole('link', { name: 'StudyMate home' }).focus();
  await page.keyboard.press('Tab');
  await expect(toggle).toBeFocused();
  expect(await focusRingVisible(page), 'Fokus auf «Guest» sichtbar').toBe(true);
  await page.keyboard.press('Enter');
  await expect(toggle).toHaveAttribute('aria-expanded', 'true');
  await expect(panel).toBeVisible();
  await expect(panel).toContainText(GUEST_TEXT);
  await expect(toggle).toBeFocused();

  await page.keyboard.press('Tab');
  await expect(panel.getByRole('link', { name: 'Sign in' })).toBeFocused();
  expect(await focusRingVisible(page), 'Fokus auf «Sign in» sichtbar').toBe(true);
  await page.keyboard.press('Tab');
  await expect(panel.getByRole('button', { name: 'Leave guest mode' })).toBeFocused();
  expect(await focusRingVisible(page), 'Fokus auf «Leave guest mode» sichtbar').toBe(true);

  for (const scheme of SCHEMES) {
    await page.emulateMedia({ colorScheme: scheme });
    await settle(page);
    await page.screenshot({ path: screenshotPath('account', `${testInfo.project.name}-guest-panel-${scheme}.png`) });
    expect(await axeViolations(page), `axe aufgeklappt (${scheme})`).toEqual([]);
  }
  expect(await smallTapTargets(page), 'Tippziele aufgeklappt').toEqual([]);

  await page.keyboard.press('Escape');
  await expect(panel).toBeHidden();
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  await expect(toggle).toBeFocused();

  // Leertaste klappt ebenfalls auf; wer mit Tab hinausgeht, schliesst den Bereich (er verdeckt sonst die Seite)
  await page.keyboard.press('Space');
  await expect(panel).toBeVisible();
  // Im Bereich: «Sign in», «Leave guest mode», «Download my data», «Privacy»; danach hinaus
  await page.keyboard.press('Tab');
  await page.keyboard.press('Tab');
  await page.keyboard.press('Tab');
  await expect(panel.getByRole('link', { name: 'Download my data' })).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(panel.getByRole('link', { name: 'Privacy' })).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(page.locator('#account .topbar-signin')).toBeFocused();
  await expect(panel).toBeHidden();
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  // Rückwärts aus dem Knopf hinaus ebenso
  await toggle.focus();
  await page.keyboard.press('Enter');
  await expect(panel).toBeVisible();
  await page.keyboard.press('Shift+Tab');
  await expect(page.getByRole('link', { name: 'StudyMate home' })).toBeFocused();
  await expect(panel).toBeHidden();
  expect(errors, 'Konsolenfehler').toEqual([]);
});

test('«Guest» mit Maus oder Finger: Klick daneben schliesst, Text im Bereich nicht; «Sign in» darin führt zur Anmeldung; Zurück schliesst', async ({ page }, testInfo) => {
  const errors = collectPageErrors(page);
  await becomeGuest(page);
  await page.goto(STUDYMATE_TEST_URL);
  const toggle = page.getByRole('button', { name: 'Guest', exact: true });
  const panel = page.locator('#account-panel');

  await toggle.click();
  await expect(panel).toBeVisible();
  await panel.getByText('What you save is only available in this browser', { exact: false }).click();
  await expect(panel).toBeVisible();
  // Daneben: unter den Bereich (er liegt über der Seite), auf dem Handy mit dem Finger
  const box = await panel.boundingBox();
  const outside = { x: (box?.x ?? 0) + 8, y: (box?.y ?? 0) + (box?.height ?? 0) + 24 };
  if (testInfo.project.name === 'phone') await page.touchscreen.tap(outside.x, outside.y);
  else await page.mouse.click(outside.x, outside.y);
  await expect(panel).toBeHidden();
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');

  await toggle.click();
  await expect(panel).toBeVisible();
  await toggle.click();
  await expect(panel).toBeHidden();

  await toggle.click();
  await panel.getByRole('link', { name: 'Sign in' }).click();
  await expect(page).toHaveURL(`${STUDYMATE_TEST_URL}/login`);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Sign in');
  await expect(page.getByRole('heading', { level: 1 })).toBeFocused();
  await expect(panel).toBeHidden();
  await expect(page.locator('#account .topbar-signin')).toHaveAttribute('aria-current', 'page');

  await toggle.click();
  await expect(panel).toBeVisible();
  await expect(panel.getByRole('link', { name: 'Sign in' })).toHaveAttribute('aria-current', 'page');
  await page.goBack();
  await expect(page).toHaveURL(`${STUDYMATE_TEST_URL}/`);
  await expect(panel).toBeHidden();
  expect(errors, 'Konsolenfehler').toEqual([]);
});

test('Aufgeklappter Bereich passt auf jede Breite: keine Scrollleiste, nichts ragt hinaus, Kopfzeile bleibt einzeilig', async ({ page }, testInfo) => {
  await becomeGuest(page);
  await page.goto(STUDYMATE_TEST_URL);
  await page.getByRole('button', { name: 'Guest', exact: true }).click();
  const panel = page.locator('#account-panel');
  await expect(panel).toBeVisible();
  const widths = sweep(testInfo);
  expect(await widthsWithOverflow(page, widths), 'Scrollleiste (Erklärung)').toEqual([]);
  expect(await panelOutside(page, widths), 'Bereich ragt hinaus (Erklärung)').toEqual([]);
  expect(await tallHeaderWidths(page, widths), 'zweizeilige Kopfzeile').toEqual([]);

  await panel.getByRole('button', { name: 'Leave guest mode' }).click();
  await expect(panel.getByRole('button', { name: 'Delete and leave' })).toBeVisible();
  expect(await widthsWithOverflow(page, widths), 'Scrollleiste (Bestätigung)').toEqual([]);
  expect(await panelOutside(page, widths), 'Bereich ragt hinaus (Bestätigung)').toEqual([]);
  expect(await smallTapTargets(page), 'Tippziele').toEqual([]);
});

test('«Leave guest mode»: Bestätigung sagt, was gelöscht wird; Abbrechen und Escape lassen alles stehen; Bestätigen beendet den Gast wirklich', async ({ page, context, request }, testInfo) => {
  const errors = collectPageErrors(page);
  // Wie ein echter Gast über die Anmeldeseite, dann etwas speichern (Modul mit Prüfungsdatum)
  await page.goto(`${STUDYMATE_TEST_URL}/login`);
  await page.getByRole('link', { name: 'Continue without signing in' }).click();
  await expect(page.locator('#notice-status')).toHaveText("You're using StudyMate as a guest.");
  const examDate = new Date(Date.now() + 30 * 24 * 60 * 60_000).toISOString().slice(0, 10);
  expect((await page.request.post(`${STUDYMATE_TEST_URL}/api/my-modules/901`, { headers: JSON_HEADERS, data: '{}' })).status()).toBe(200);
  expect((await page.request.put(`${STUDYMATE_TEST_URL}/api/my-modules/901/exam-date`, {
    headers: JSON_HEADERS, data: JSON.stringify({ examDate }),
  })).status()).toBe(200);
  const old = (await context.cookies()).find((cookie) => cookie.name === SESSION_COOKIE);
  expect(old, 'Session-Cookie des Gasts').toBeTruthy();
  const oldCookie = { Cookie: `${old?.name}=${old?.value}` };
  expect((await (await request.get(`${STUDYMATE_TEST_URL}/api/my-modules`, { headers: oldCookie })).json()).modules).toHaveLength(1);

  const toggle = page.getByRole('button', { name: 'Guest', exact: true });
  const panel = page.locator('#account-panel');
  const leave = panel.getByRole('button', { name: 'Leave guest mode' });
  const question = panel.locator('#leave-guest-text');
  const confirm = panel.getByRole('button', { name: 'Delete and leave' });

  await toggle.click();
  await leave.click();
  await expect(question).toHaveText(CONFIRM_TEXT);
  await expect(question).toBeFocused();
  await expect(confirm).toBeVisible();
  await expect(confirm).toHaveAccessibleDescription(CONFIRM_TEXT);
  await expect(leave).toBeHidden();
  for (const scheme of SCHEMES) {
    await page.emulateMedia({ colorScheme: scheme });
    await settle(page);
    await page.screenshot({ path: screenshotPath('account', `${testInfo.project.name}-leave-confirm-${scheme}.png`) });
    expect(await axeViolations(page), `axe Bestätigung (${scheme})`).toEqual([]);
  }
  expect(await smallTapTargets(page), 'Tippziele').toEqual([]);

  // Abbrechen: zurück zur Erklärung, Fokus auf «Leave guest mode», nichts gelöscht
  await panel.getByRole('button', { name: 'Cancel' }).click();
  await expect(leave).toBeFocused();
  await expect(question).toBeHidden();
  expect(await sessionUser(page)).toEqual({ isGuest: true, email: null });

  // Per Tastatur noch einmal, dann Escape: Bereich zu, Fokus auf «Guest», beim Öffnen wieder die Erklärung
  await page.keyboard.press('Enter');
  await expect(question).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(panel).toBeHidden();
  await expect(toggle).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(leave).toBeVisible();
  await expect(question).toBeHidden();
  expect(await sessionUser(page)).toEqual({ isGuest: true, email: null });

  // Bestätigen nur mit Tastatur: Tab auf «Leave guest mode», Enter, Tab auf «Delete and leave», Enter
  await page.keyboard.press('Tab');
  await page.keyboard.press('Tab');
  await expect(leave).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(question).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(confirm).toBeFocused();
  expect(await focusRingVisible(page), 'Fokus auf «Delete and leave» sichtbar').toBe(true);
  await page.keyboard.press('Enter');

  // Wie beim Abmelden: neu geladene Startseite, Meldung, «Sign in» statt «Guest»
  await expect(page).toHaveURL(`${STUDYMATE_TEST_URL}/`);
  await expect(page.locator('#notice-status')).toHaveText("You're signed out.");
  await expect(page.locator('#account').getByRole('link', { name: 'Sign in' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Guest', exact: true })).toHaveCount(0);
  expect(await sessionUser(page)).toBeNull();
  expect((await context.cookies()).some((cookie) => cookie.name === SESSION_COOKIE), 'Cookie gelöscht').toBe(false);

  // Das alte Cookie gilt nicht mehr: kein Status, keine Daten, kein Schreiben
  expect((await (await request.get(`${STUDYMATE_TEST_URL}/api/session`, { headers: oldCookie })).json()).user).toBeNull();
  expect((await (await request.get(`${STUDYMATE_TEST_URL}/api/my-modules`, { headers: oldCookie })).json()).modules).toEqual([]);
  const write = await request.post(`${STUDYMATE_TEST_URL}/api/my-modules/901`, { headers: { ...oldCookie, ...JSON_HEADERS }, data: '{}' });
  expect(write.status()).toBe(401);
  await settle(page);
  await page.screenshot({ path: screenshotPath('account', `${testInfo.project.name}-left-guest-mode.png`) });
  expect(errors, 'Konsolenfehler').toEqual([]);
});

test('«Leave guest mode» scheitert (offline, Serverfehler): Meldung, Knopf wieder bedienbar, Fokus bleibt, Gast bleibt', async ({ page }, testInfo) => {
  await becomeGuest(page);
  await page.goto(STUDYMATE_TEST_URL);
  await page.getByRole('button', { name: 'Guest', exact: true }).click();
  const panel = page.locator('#account-panel');
  await panel.getByRole('button', { name: 'Leave guest mode' }).click();
  const confirm = panel.getByRole('button', { name: 'Delete and leave' });
  const path = '**/api/auth/delete-anonymous-user';

  // Die Meldung steht unter der Kopfzeile (angesagt) und im Bereich, der auf dem Handy darüber liegt
  const offline = "Leaving guest mode didn't work. Check your connection and try again.";
  await page.route(path, (route) => route.abort('internetdisconnected'));
  await confirm.click();
  await expect(page.locator('#notice-alert')).toHaveText(offline);
  await expect(panel.locator('#leave-guest-error')).toHaveText(offline);
  await expect(panel.locator('#leave-guest-error')).toBeVisible();
  await expect(confirm).toHaveAccessibleDescription(`${CONFIRM_TEXT} ${offline}`);
  await expect(confirm).not.toHaveAttribute('aria-disabled', 'true');
  await expect(confirm).toHaveText('Delete and leave');
  await expect(confirm).toBeFocused();
  await expect(panel).toBeVisible();
  await settle(page);
  await page.screenshot({ path: screenshotPath('account', `${testInfo.project.name}-leave-failed.png`) });
  expect(await axeViolations(page), 'axe mit Fehler').toEqual([]);
  await page.unroute(path);

  const serverError = "Leaving guest mode didn't work. Try again.";
  await page.route(path, (route) => route.fulfill({ status: 500, contentType: 'application/json', body: '{"code":"FAILED_TO_DELETE_ANONYMOUS_USER"}' }));
  await page.keyboard.press('Enter');
  await expect(page.locator('#notice-alert')).toHaveText(serverError);
  await expect(panel.locator('#leave-guest-error')).toHaveText(serverError);
  await expect(confirm).not.toHaveAttribute('aria-disabled', 'true');
  await expect(confirm).toBeFocused();
  await page.unroute(path);
  await expect(page.getByRole('button', { name: 'Guest', exact: true })).toBeVisible();
  expect(await sessionUser(page)).toEqual({ isGuest: true, email: null });

  // Abbrechen und neu bestätigen wollen: Der alte Fehler steht nicht mehr da
  await panel.getByRole('button', { name: 'Cancel' }).click();
  await panel.getByRole('button', { name: 'Leave guest mode' }).click();
  await expect(panel.locator('#leave-guest-error')).toBeEmpty();
});

test('Zweiter Tab: «Leave guest mode» in einem Tab räumt den anderen sofort auf', async ({ page, context }) => {
  await becomeGuest(page);
  await page.goto(STUDYMATE_TEST_URL);
  const other = await context.newPage();
  await other.goto(`${STUDYMATE_TEST_URL}/login`);
  await expect(other.getByRole('button', { name: 'Guest', exact: true })).toBeVisible();

  await page.getByRole('button', { name: 'Guest', exact: true }).click();
  await page.locator('#account-panel').getByRole('button', { name: 'Leave guest mode' }).click();
  await page.locator('#account-panel').getByRole('button', { name: 'Delete and leave' }).click();
  await expect(page.locator('#notice-status')).toHaveText("You're signed out.");

  await expect(other.locator('#notice-status')).toHaveText("You're signed out.");
  await expect(other.locator('#account').getByRole('link', { name: 'Sign in' })).toBeVisible();
  await expect(other.getByRole('button', { name: 'Guest', exact: true })).toHaveCount(0);
});

test('Konto: Kürzel, Adresse wo Platz ist, volle Adresse im Bereich; Escape und Tab schliessen ihn', async ({ page }, testInfo) => {
  const errors = collectPageErrors(page);
  const email = schoolEmail(testInfo, 'lea', 'beispiel');
  await signInAs(page, email);
  await page.goto(STUDYMATE_TEST_URL);
  const toggle = page.getByRole('button', { name: `Signed in as ${email}` });
  const panel = page.locator('#account-panel');
  await expect(toggle.locator('.account-avatar')).toHaveText('LB');
  await expect(toggle).toHaveAccessibleName(`LB signed in as ${email}`);
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');

  await toggle.click();
  await expect(panel).toBeVisible();
  await expect(panel).toContainText(`Signed in as ${email}.`);
  await expect(panel).toContainText('Your modules, test dates and practice progress are saved in this account.');
  for (const scheme of SCHEMES) {
    await page.emulateMedia({ colorScheme: scheme });
    await settle(page);
    await page.screenshot({ path: screenshotPath('account', `${testInfo.project.name}-account-panel-${scheme}.png`) });
    expect(await axeViolations(page), `axe aufgeklappt (${scheme})`).toEqual([]);
  }
  expect(await panelOutside(page, sweep(testInfo)), 'Bereich ragt hinaus').toEqual([]);
  expect(await widthsWithOverflow(page, sweep(testInfo)), 'Scrollleiste').toEqual([]);

  await page.keyboard.press('Escape');
  await expect(panel).toBeHidden();
  await expect(toggle).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(panel).toBeVisible();
  // Im Bereich: «Download my data», «Privacy», «Delete my account»; danach hinaus auf «Sign out»
  await page.keyboard.press('Tab');
  await expect(panel.getByRole('link', { name: 'Download my data' })).toBeFocused();
  await page.keyboard.press('Tab');
  await page.keyboard.press('Tab');
  await expect(panel.getByRole('button', { name: 'Delete my account' })).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(page.getByRole('button', { name: 'Sign out' })).toBeFocused();
  await expect(panel).toBeHidden();
  expect(await focusRingVisible(page), 'Fokus auf «Sign out» sichtbar').toBe(true);
  expect(errors, 'Konsolenfehler').toEqual([]);
});

test('Abmelden läuft: «Signing out…» macht die Kopfzeile auch bei 318 px nicht zweizeilig', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'phone', 'betrifft nur schmale Breiten');
  const errors = collectPageErrors(page);
  await signInAs(page, schoolEmail(testInfo, 'tim', 'abmelden'));
  await page.goto(STUDYMATE_TEST_URL);
  const signOut = page.getByRole('button', { name: 'Sign out' });
  await expect(signOut).toBeVisible();
  /** @type {() => void} */
  let release = () => {};
  const gate = new Promise((resolve) => {
    release = () => resolve(undefined);
  });
  await page.route('**/api/auth/sign-out', async (route) => {
    await gate;
    await route.continue().catch(() => {});
  });
  await signOut.click();
  await expect(page.getByRole('button', { name: 'Signing out…' })).toHaveAttribute('aria-disabled', 'true');
  expect(await tallHeaderWidths(page, [318, 320, 330, 340, 359, 360, 375, 399, 400]), 'zweizeilige Kopfzeile beim Abmelden').toEqual([]);
  expect(await smallTapTargets(page), 'Tippziele').toEqual([]);
  await page.setViewportSize({ width: 320, height: 812 });
  await settle(page);
  await page.screenshot({ path: screenshotPath('account', `${testInfo.project.name}-signing-out-320.png`) });
  release();
  await expect(page.locator('#notice-status')).toHaveText("You're signed out.");
  expect(errors, 'Konsolenfehler (z. B. CSP)').toEqual([]);
});
