// Datenschutz im Browser (Schritt 12): Seite /privacy mit der Live-Zeile zur KI (Server ohne und mit
// KI, Notschalter), Link «Privacy» in der Fusszeile jeder Seite, «Download my data» für Konto und
// Gast (Inhalt der heruntergeladenen JSON-Datei), «Delete my account» nur mit der Tastatur (Abbrechen,
// Escape, Bestätigen; danach abgemeldet, Meldung, gleiche Adresse gibt ein leeres Konto). Dazu
// Layout und Zugänglichkeit hell und dunkel, Handy und Desktop: Seite und Bestätigung im Konto-Bereich.
import fs from 'node:fs';
import { expect, test } from '@playwright/test';
import { STUDYMATE_AI_TEST_URL, STUDYMATE_TEST_URL } from '../playwright.config.js';
import { aiOff, aiOn } from './ai-control.js';
import {
  WCAG_TEXT_SPACING, axeViolations, collectPageErrors, overlappingElements, screenshotPath, settle, smallTapTargets, tabThrough, widthsFor,
  widthsWithOverflow,
} from './layout-checks.js';
import { lastSignInLink } from './outbox.js';
import { zurichDay } from '../shared/progress.js';

const SESSION_COOKIE = 'better-auth.session_token';
const JSON_HEADERS = { Origin: STUDYMATE_TEST_URL, 'Content-Type': 'application/json' };
const SCHEMES = /** @type {const} */ (['light', 'dark']);
const NO_AI = "This server doesn't use the AI at the moment: nothing is sent to Anthropic.";
const USES_AI = 'This server uses the AI.';
const DELETE_TEXT = 'Delete your account? This permanently deletes your account, modules, test dates, practice progress, worksheets '
  + 'and reports. You can download your data first.';
const DELETED_NOTICE = 'Your account and all its data were deleted.';
const DOWNLOAD_NAME = /^studymate-data-\d{4}-\d{2}-\d{2}\.json$/;

/**
 * Eindeutige Schuladresse für diesen Lauf (höchstens 3 Links pro Adresse und 15 Minuten).
 * @param {import('@playwright/test').TestInfo} testInfo
 * @param {string} first
 * @param {string} last
 */
function schoolEmail(testInfo, first, last) {
  return `${first}.${last}${testInfo.project.name}${testInfo.repeatEachIndex}${testInfo.retry}${Date.now().toString(36)}@stu.gbchur.ch`;
}

/** @param {import('@playwright/test').Page} page */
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

/**
 * Speichert Modul 901 mit Prüfungsdatum (über die Schnittstelle, mit dem Cookie des Browsers).
 * @param {import('@playwright/test').Page} page
 */
async function saveModule(page) {
  const examDate = new Date(Date.now() + 30 * 24 * 60 * 60_000).toISOString().slice(0, 10);
  expect((await page.request.post(`${STUDYMATE_TEST_URL}/api/my-modules/901`, { headers: JSON_HEADERS, data: '{}' })).status()).toBe(200);
  expect((await page.request.put(`${STUDYMATE_TEST_URL}/api/my-modules/901/exam-date`, {
    headers: JSON_HEADERS, data: JSON.stringify({ examDate }),
  })).status()).toBe(200);
  return examDate;
}

/** @param {import('@playwright/test').Page} page */
async function sessionUser(page) {
  return (await (await page.request.get(`${STUDYMATE_TEST_URL}/api/session`)).json()).user;
}

/**
 * Lädt über «Download my data» herunter und liest die JSON-Datei.
 * @param {import('@playwright/test').Page} page
 */
async function downloadMyData(page) {
  const panel = page.locator('#account-panel');
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    panel.getByRole('link', { name: 'Download my data' }).click(),
  ]);
  expect(download.suggestedFilename()).toMatch(DOWNLOAD_NAME);
  return { name: download.suggestedFilename(), data: JSON.parse(fs.readFileSync(await download.path(), 'utf8')) };
}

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

/** Breiten der Prüfung: Handy ab 320 px, Desktop ab 720 px @param {import('@playwright/test').TestInfo} testInfo */
const sweep = (testInfo) => widthsFor(testInfo.project.name);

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

for (const [label, base, line] of /** @type {const} */ ([['ohne KI', STUDYMATE_TEST_URL, NO_AI], ['mit KI', STUDYMATE_AI_TEST_URL, USES_AI]])) {
  test(`Seite «Privacy» (Server ${label}): Inhalt, Überschriften, Live-Zeile zur KI`, async ({ page }) => {
    const errors = collectPageErrors(page);
    const res = await page.goto(`${base}/privacy`);
    expect(res?.status()).toBe(200);
    await expect(page).toHaveTitle('Privacy · StudyMate');
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Privacy');
    await expect(page.getByRole('heading', { level: 2 })).toHaveText(['What StudyMate stores', 'AI', 'What you can do']);
    await expect(page.locator('.privacy-ai-state')).toHaveText(line);
    await expect(page.locator('.privacy-ai-state')).toHaveRole('status');
    const main = page.locator('main');
    await expect(main).toContainText('StudyMate is a school project and still in development.');
    await expect(main).toContainText("StudyMate doesn't store your IP address or browser details with a session.");
    await expect(main).toContainText("There's no tracking, no advertising and no content from other websites.");
    await expect(main).toContainText('Claude API of Anthropic in the USA. Your email address and your answers are not sent.');
    await expect(main).toContainText('Download my data (in the account menu) gives you everything StudyMate stores about you as a JSON file.');
    await expect(main).toContainText('As a guest, Leave guest mode does the same.');
    await expect(main).toContainText('The public server makes a backup every night and keeps it for up to 14 days.');
    // Die Sektionen sind über ihre Überschrift benannt
    for (const name of ['What StudyMate stores', 'AI', 'What you can do']) await expect(page.getByRole('region', { name })).toBeVisible();
    await page.getByRole('link', { name: 'Start page' }).click();
    await expect(page).toHaveURL(`${base}/`);
    expect(errors, 'Konsolenfehler').toEqual([]);
  });
}

test('Seite «Privacy»: Notschalter «KI aus» und nicht erreichbarer Server ändern die Zeile ehrlich', async ({ page }) => {
  await page.goto(`${STUDYMATE_AI_TEST_URL}/privacy`);
  await expect(page.locator('.privacy-ai-state')).toHaveText(USES_AI);
  aiOff();
  try {
    await page.reload();
    await expect(page.locator('.privacy-ai-state')).toHaveText(NO_AI);
  } finally {
    aiOn();
  }
  await page.reload();
  await expect(page.locator('.privacy-ai-state')).toHaveText(USES_AI);

  // Kein Netz für /api/session: keine Behauptung, nur «unklar»
  await page.route('**/api/session', (route) => route.abort('internetdisconnected'));
  await page.reload();
  await expect(page.locator('.privacy-ai-state')).toHaveText("StudyMate can't be reached, so it's unclear whether this server uses the AI.");
  await page.unroute('**/api/session');
});

test('Fusszeile: «Privacy» auf jeder Seite, führt zur Seite, Fokus auf die Überschrift; Zurück geht zurück', async ({ page }) => {
  const errors = collectPageErrors(page);
  await becomeGuest(page);
  const pages = [
    ['/', null],
    ['/login', 'Sign in'],
    ['/module/901', null],
    ['/module/901/progress', null],
    ['/module/901/practice', null],
    ['/module/901/files', null],
    ['/privacy', 'Privacy'],
    ['/gibt-es-nicht', null],
  ];
  for (const [path, heading] of pages) {
    await page.goto(`${STUDYMATE_TEST_URL}${path}`);
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    if (heading) await expect(page.getByRole('heading', { level: 1 })).toHaveText(heading);
    const footer = page.getByRole('contentinfo');
    await expect(footer, path ?? '').toHaveCount(1);
    const link = footer.getByRole('link', { name: 'Privacy' });
    await link.scrollIntoViewIfNeeded();
    await expect(link, path ?? '').toBeVisible();
    await link.click();
    await expect(page).toHaveURL(`${STUDYMATE_TEST_URL}/privacy`);
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Privacy');
    // Auf /privacy selbst bleibt die Seite stehen (Link auf die aktuelle Seite)
    if (path === '/privacy') continue;
    await expect(page.getByRole('heading', { level: 1 })).toBeFocused();
    await page.goBack();
    await expect(page).toHaveURL(`${STUDYMATE_TEST_URL}${path}`);
  }
  // Mit der Tastatur: Enter auf dem Link in der Fusszeile
  await page.goto(`${STUDYMATE_TEST_URL}/login`);
  await page.getByRole('contentinfo').getByRole('link', { name: 'Privacy' }).focus();
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(`${STUDYMATE_TEST_URL}/privacy`);
  await expect(page.getByRole('heading', { level: 1 })).toBeFocused();
  // 404 meldet der Browser als Ladefehler des Dokuments; das zählt collectPageErrors nicht
  expect(errors, 'Konsolenfehler').toEqual([]);
});

test('«Download my data» (Konto): Datei studymate-data-….json mit Konto, Modul und Prüfungsdatum', async ({ page }, testInfo) => {
  const errors = collectPageErrors(page);
  const email = schoolEmail(testInfo, 'dora', 'download');
  await signInAs(page, email);
  const examDate = await saveModule(page);
  await page.goto(STUDYMATE_TEST_URL);
  await page.getByRole('button', { name: `Signed in as ${email}` }).click();
  const panel = page.locator('#account-panel');
  await expect(panel.getByRole('link', { name: 'Download my data' })).toHaveAttribute('href', '/api/account/export');
  await expect(panel.getByRole('link', { name: 'Privacy' })).toHaveAttribute('href', '/privacy');

  const { name, data } = await downloadMyData(page);
  expect(name).toBe(`studymate-data-${zurichDay(new Date())}.json`);
  expect(Object.keys(data)).toEqual(['exportedAt', 'about', 'account', 'sessions', 'modules', 'rounds', 'roundItems', 'answers', 'questionStates',
    'sheets', 'sheetQuestions', 'reports', 'jobs']);
  expect(data.account).toEqual(expect.objectContaining({ email, guest: false, emailVerified: true, createdAt: expect.any(String), updatedAt: expect.any(String) }));
  expect(data.modules).toEqual([{ module: '901', examDate, lastOpenedAt: expect.any(String) }]);
  expect(data.sessions).toHaveLength(1);
  expect([data.sessions[0].ipAddress, data.sessions[0].userAgent], 'keine IP, kein Browser (wie /privacy sagt)').toEqual([null, null]);
  for (const key of ['rounds', 'roundItems', 'answers', 'questionStates', 'sheets', 'sheetQuestions', 'reports', 'jobs']) expect(data[key], key).toEqual([]);
  // Die Seite bleibt, wo sie war (kein Seitenwechsel durch den Router)
  await expect(page).toHaveURL(`${STUDYMATE_TEST_URL}/`);
  await expect(page.getByRole('button', { name: `Signed in as ${email}` })).toBeVisible();
  expect(errors, 'Konsolenfehler').toEqual([]);
});

test('Gast: «Download my data» und «Privacy» im Bereich; die Datei sagt «guest» ohne Adresse', async ({ page }, testInfo) => {
  const errors = collectPageErrors(page);
  await becomeGuest(page);
  await saveModule(page);
  await page.goto(STUDYMATE_TEST_URL);
  const toggle = page.getByRole('button', { name: 'Guest', exact: true });
  await toggle.click();
  const panel = page.locator('#account-panel');
  await expect(panel.getByRole('link', { name: 'Download my data' })).toBeVisible();
  await expect(panel.getByRole('link', { name: 'Privacy' })).toBeVisible();
  await expect(panel.getByRole('button', { name: 'Delete my account' })).toHaveCount(0);
  await settle(page);
  await page.screenshot({ path: screenshotPath('privacy', `${testInfo.project.name}-guest-panel.png`) });
  expect(await smallTapTargets(page), 'Tippziele').toEqual([]);

  const { data } = await downloadMyData(page);
  expect(data.account).toEqual(expect.objectContaining({ email: null, guest: true, emailVerified: false, createdAt: expect.any(String) }));
  expect(data.modules.map((/** @type {any} */ m) => m.module)).toEqual(['901']);

  // «Privacy» im Bereich: Seite wechselt, Bereich zu
  await toggle.click();
  await panel.getByRole('link', { name: 'Privacy' }).click();
  await expect(page).toHaveURL(`${STUDYMATE_TEST_URL}/privacy`);
  await expect(panel).toBeHidden();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Privacy');
  expect(errors, 'Konsolenfehler').toEqual([]);
});

test('«Delete my account» nur mit der Tastatur: Abbrechen und Escape lassen alles stehen; Bestätigen löscht, meldet ab und sagt es', async ({ page, context, request }, testInfo) => {
  const errors = collectPageErrors(page);
  const email = schoolEmail(testInfo, 'karl', 'konto');
  await signInAs(page, email);
  await saveModule(page);
  const before = await (await page.request.get(`${STUDYMATE_TEST_URL}/api/account/export`)).json();
  const old = (await context.cookies()).find((cookie) => cookie.name === SESSION_COOKIE);
  expect(old, 'Session-Cookie').toBeTruthy();
  const oldCookie = { Cookie: `${old?.name}=${old?.value}` };
  await page.goto(STUDYMATE_TEST_URL);

  const toggle = page.getByRole('button', { name: `Signed in as ${email}` });
  const panel = page.locator('#account-panel');
  const remove = panel.getByRole('button', { name: 'Delete my account' });
  const question = panel.locator('#delete-account-text');
  const confirm = panel.locator('[data-action="confirm-delete-account"]');
  const cancel = panel.getByRole('button', { name: 'Cancel' });

  // Vom Seitenanfang: Tab auf «StudyMate home», Tab auf das Konto, Enter klappt auf
  await page.keyboard.press('Tab');
  await expect(page.getByRole('link', { name: 'StudyMate home' })).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(toggle).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(panel).toBeVisible();
  await page.keyboard.press('Tab');
  await expect(panel.getByRole('link', { name: 'Download my data' })).toBeFocused();
  expect(await focusRingVisible(page), 'Fokus auf «Download my data» sichtbar').toBe(true);
  await page.keyboard.press('Tab');
  await expect(panel.getByRole('link', { name: 'Privacy' })).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(remove).toBeFocused();
  expect(await focusRingVisible(page), 'Fokus auf «Delete my account» sichtbar').toBe(true);

  // Bestätigung: Fokus auf dem Satz, der sagt, was gelöscht wird; dann Abbrechen
  await page.keyboard.press('Enter');
  await expect(question).toBeFocused();
  await expect(question).toHaveText(DELETE_TEXT);
  await expect(confirm).toHaveText('Delete my account');
  await expect(confirm).toHaveAccessibleDescription(DELETE_TEXT);
  await expect(panel.locator('[data-view="info"]')).toBeHidden();
  await page.keyboard.press('Tab');
  await expect(confirm).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(cancel).toBeFocused();
  expect(await focusRingVisible(page), 'Fokus auf «Cancel» sichtbar').toBe(true);
  await page.keyboard.press('Enter');
  await expect(remove).toBeFocused();
  await expect(question).toBeHidden();
  expect(await sessionUser(page)).toEqual({ isGuest: false, email });

  // Noch einmal, dann Escape: Bereich zu, Fokus auf dem Konto, beim Öffnen wieder die Erklärung
  await page.keyboard.press('Enter');
  await expect(question).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(panel).toBeHidden();
  await expect(toggle).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(remove).toBeVisible();
  await expect(question).toBeHidden();
  expect(await sessionUser(page)).toEqual({ isGuest: false, email });

  // Bestätigen: Tab ×3 auf «Delete my account», Enter, Tab auf den roten Knopf, Enter
  for (let i = 0; i < 3; i++) await page.keyboard.press('Tab');
  await expect(remove).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(question).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(confirm).toBeFocused();
  expect(await focusRingVisible(page), 'Fokus auf dem roten Knopf sichtbar').toBe(true);
  await page.keyboard.press('Enter');

  // Neu geladene Startseite: Meldung, abgemeldet, Cookie weg
  await expect(page).toHaveURL(`${STUDYMATE_TEST_URL}/`);
  await expect(page.locator('#notice-status')).toHaveText(DELETED_NOTICE);
  await expect(page.locator('#account').getByRole('link', { name: 'Sign in' })).toBeVisible();
  await expect(page.getByRole('button', { name: `Signed in as ${email}` })).toHaveCount(0);
  expect(await sessionUser(page)).toBeNull();
  expect((await context.cookies()).some((cookie) => cookie.name === SESSION_COOKIE), 'Cookie gelöscht').toBe(false);
  await settle(page);
  await page.screenshot({ path: screenshotPath('privacy', `${testInfo.project.name}-account-deleted.png`) });
  // Die Meldung kommt nur einmal: Neu laden zeigt sie nicht mehr
  await page.reload();
  await expect(page.locator('#account').getByRole('link', { name: 'Sign in' })).toBeVisible();
  await expect(page.locator('#notice-status')).not.toHaveText(DELETED_NOTICE);

  // Das alte Cookie gilt nicht mehr
  expect((await (await request.get(`${STUDYMATE_TEST_URL}/api/session`, { headers: oldCookie })).json()).user).toBeNull();
  expect((await request.get(`${STUDYMATE_TEST_URL}/api/account/export`, { headers: oldCookie })).status()).toBe(401);

  // Gleiche Adresse: frisches, leeres Konto
  await signInAs(page, email);
  await page.reload();
  await expect(page.getByRole('button', { name: `Signed in as ${email}` })).toBeVisible();
  const fresh = await (await page.request.get(`${STUDYMATE_TEST_URL}/api/account/export`)).json();
  expect(fresh.account.email).toBe(email);
  expect(Date.parse(fresh.account.createdAt)).toBeGreaterThanOrEqual(Date.parse(before.account.createdAt));
  expect(fresh.account.createdAt).not.toBe(before.account.createdAt);
  expect(before.modules).toHaveLength(1);
  expect(fresh.modules).toEqual([]);
  expect((await (await page.request.get(`${STUDYMATE_TEST_URL}/api/my-modules`)).json()).modules).toEqual([]);
  expect(errors, 'Konsolenfehler').toEqual([]);
});

test('«Delete my account» scheitert (offline, Serverfehler, Session abgelaufen): Meldung im Bereich, Knopf bedienbar, Konto bleibt', async ({ page }, testInfo) => {
  const email = schoolEmail(testInfo, 'fritz', 'fehler');
  await signInAs(page, email);
  await page.goto(STUDYMATE_TEST_URL);
  await page.getByRole('button', { name: `Signed in as ${email}` }).click();
  const panel = page.locator('#account-panel');
  await panel.getByRole('button', { name: 'Delete my account' }).click();
  const confirm = panel.locator('[data-action="confirm-delete-account"]');
  const path = '**/api/account/delete';

  const offline = "Deleting your account didn't work. Check your connection and try again.";
  await page.route(path, (route) => route.abort('internetdisconnected'));
  await confirm.click();
  await expect(page.locator('#notice-alert')).toHaveText(offline);
  await expect(panel.locator('#delete-account-error')).toHaveText(offline);
  await expect(confirm).toHaveAccessibleDescription(`${DELETE_TEXT} ${offline}`);
  await expect(confirm).not.toHaveAttribute('aria-disabled', 'true');
  await expect(confirm).toHaveText('Delete my account');
  await expect(confirm).toBeFocused();
  await page.unroute(path);

  await page.route(path, (route) => route.fulfill({ status: 500, contentType: 'application/json', body: '{"error":"internal"}' }));
  await page.keyboard.press('Enter');
  await expect(panel.locator('#delete-account-error')).toHaveText("Deleting your account didn't work. Try again.");
  await page.unroute(path);

  await page.route(path, (route) => route.fulfill({ status: 401, contentType: 'application/json', body: '{"error":"not_signed_in"}' }));
  await page.keyboard.press('Enter');
  await expect(page.locator('#notice-alert')).toHaveText('Your session has ended. Sign in again to delete your account.');
  await page.unroute(path);
  expect(await sessionUser(page)).toEqual({ isGuest: false, email });
});

test('Layout und Zugänglichkeit: Seite «Privacy» hell und dunkel, keine Scrollleiste, Tippziele, Fokus, Textabstände', async ({ page }, testInfo) => {
  const errors = collectPageErrors(page);
  await page.goto(`${STUDYMATE_TEST_URL}/privacy`);
  await expect(page.locator('.privacy-ai-state')).toHaveText(NO_AI);
  expect(await widthsWithOverflow(page, sweep(testInfo)), 'Scrollleiste').toEqual([]);
  for (const scheme of SCHEMES) {
    await page.emulateMedia({ colorScheme: scheme });
    await settle(page);
    await page.screenshot({ path: screenshotPath('privacy', `${testInfo.project.name}-privacy-${scheme}.png`), fullPage: true });
    expect(await axeViolations(page), `axe ${scheme}`).toEqual([]);
    const tab = await tabThrough(page);
    expect(tab.invisible, `Fokus ohne sichtbaren Rahmen (${scheme})`).toEqual([]);
    expect(tab.obscured, `Fokus unter der Kopfzeile (${scheme})`).toEqual([]);
  }
  expect(await smallTapTargets(page), 'Tippziele unter 44 × 44 px').toEqual([]);
  expect(await overlappingElements(page), 'Überlappungen').toEqual([]);
  expect(errors, 'Konsolenfehler').toEqual([]);
});

test.describe('Textabstände nach WCAG 1.4.12 und 200 % Text', () => {
  test.use({ bypassCSP: true });

  test('Seite «Privacy» bleibt mit grösseren Abständen und doppelter Schrift lesbar, ohne Scrollleiste', async ({ page }) => {
    await page.goto(`${STUDYMATE_TEST_URL}/privacy`);
    await expect(page.locator('.privacy-ai-state')).toHaveText(NO_AI);
    await page.addStyleTag({ content: WCAG_TEXT_SPACING });
    expect(await widthsWithOverflow(page, [320, 375, 768, 1280]), 'Scrollleiste mit Textabständen').toEqual([]);
    expect(await overlappingElements(page), 'Überlappungen mit Textabständen').toEqual([]);
    await page.addStyleTag({ content: 'html { font-size: 200% !important; }' });
    expect(await widthsWithOverflow(page, [320, 375, 768]), 'Scrollleiste bei 200 % Text').toEqual([]);
  });
});

test('Layout und Zugänglichkeit: Konto-Bereich mit der Lösch-Bestätigung, hell und dunkel, jede Breite', async ({ page }, testInfo) => {
  const errors = collectPageErrors(page);
  const email = schoolEmail(testInfo, 'lena', 'layout');
  await signInAs(page, email);
  await page.goto(STUDYMATE_TEST_URL);
  await page.getByRole('button', { name: `Signed in as ${email}` }).click();
  const panel = page.locator('#account-panel');
  await expect(panel.getByRole('link', { name: 'Download my data' })).toBeVisible();
  for (const scheme of SCHEMES) {
    await page.emulateMedia({ colorScheme: scheme });
    await settle(page);
    await page.screenshot({ path: screenshotPath('privacy', `${testInfo.project.name}-account-panel-${scheme}.png`) });
    expect(await axeViolations(page), `axe Bereich (${scheme})`).toEqual([]);
  }
  expect(await smallTapTargets(page), 'Tippziele im Bereich').toEqual([]);
  expect(await panelOutside(page, sweep(testInfo)), 'Bereich ragt hinaus').toEqual([]);
  expect(await widthsWithOverflow(page, sweep(testInfo)), 'Scrollleiste').toEqual([]);

  await panel.getByRole('button', { name: 'Delete my account' }).click();
  await expect(panel.locator('#delete-account-text')).toBeFocused();
  for (const scheme of SCHEMES) {
    await page.emulateMedia({ colorScheme: scheme });
    await settle(page);
    await page.screenshot({ path: screenshotPath('privacy', `${testInfo.project.name}-delete-confirm-${scheme}.png`) });
    expect(await axeViolations(page), `axe Bestätigung (${scheme})`).toEqual([]);
  }
  expect(await smallTapTargets(page), 'Tippziele in der Bestätigung').toEqual([]);
  expect(await panelOutside(page, sweep(testInfo)), 'Bestätigung ragt hinaus').toEqual([]);
  expect(await widthsWithOverflow(page, sweep(testInfo)), 'Scrollleiste (Bestätigung)').toEqual([]);
  expect(errors, 'Konsolenfehler').toEqual([]);
});

const PENDING_KEY = 'studymate-pending-answer';
const PENDING_VALUE = JSON.stringify({ roundId: 'x'.repeat(22), position: 0, choice: 1, clientId: 'e2e-pending-0001' });

/** @param {import('@playwright/test').Page} page */
const pendingAnswer = (page) => page.evaluate((key) => localStorage.getItem(key), PENDING_KEY);
/** @param {import('@playwright/test').Page} page */
const setPendingAnswer = (page) => page.evaluate(([key, value]) => localStorage.setItem(key, value), [PENDING_KEY, PENDING_VALUE]);

test('Wartende Antwort im Browser: Abmelden, «Leave guest mode» und «Delete my account» löschen sie; ein gescheiterter Versuch nicht', async ({ page }, testInfo) => {
  const panel = page.locator('#account-panel');

  // Abmelden
  await signInAs(page, schoolEmail(testInfo, 'sina', 'signout'));
  await page.goto(STUDYMATE_TEST_URL);
  await setPendingAnswer(page);
  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(page.locator('#notice-status')).toHaveText("You're signed out.");
  expect(await pendingAnswer(page), 'nach dem Abmelden').toBeNull();

  // Gast verlassen
  await becomeGuest(page);
  await page.goto(STUDYMATE_TEST_URL);
  await setPendingAnswer(page);
  await page.getByRole('button', { name: 'Guest', exact: true }).click();
  await panel.getByRole('button', { name: 'Leave guest mode' }).click();
  await panel.getByRole('button', { name: 'Delete and leave' }).click();
  await expect(page.locator('#notice-status')).toHaveText("You're signed out.");
  expect(await pendingAnswer(page), 'nach «Leave guest mode»').toBeNull();

  // Konto löschen: erst ohne Netz (Antwort bleibt), dann richtig
  const email = schoolEmail(testInfo, 'dirk', 'delete');
  await signInAs(page, email);
  await page.goto(STUDYMATE_TEST_URL);
  await setPendingAnswer(page);
  await page.getByRole('button', { name: `Signed in as ${email}` }).click();
  await panel.getByRole('button', { name: 'Delete my account' }).click();
  await page.route('**/api/account/delete', (route) => route.abort('internetdisconnected'));
  await panel.locator('[data-action="confirm-delete-account"]').click();
  await expect(panel.locator('#delete-account-error')).not.toBeEmpty();
  expect(await pendingAnswer(page), 'nach gescheitertem Löschen noch da').toBe(PENDING_VALUE);
  await page.unroute('**/api/account/delete');
  await panel.locator('[data-action="confirm-delete-account"]').click();
  await expect(page.locator('#notice-status')).toHaveText(DELETED_NOTICE);
  expect(await pendingAnswer(page), 'nach «Delete my account»').toBeNull();
});

test('Budget pro Person: «Waiting – your share …» bei Blättern und «The share … for the person who started this …» auf dem Dashboard', async ({ page }, testInfo) => {
  const errors = collectPageErrors(page);
  const tomorrow = new Date(Date.now() + 24 * 60 * 60_000).toISOString();
  const isSheets = (/** @type {URL} */ url) => url.pathname === '/api/sheets';
  const isModule = (/** @type {URL} */ url) => url.pathname === '/api/modules/901';

  // Blätter: ein echtes Blatt, dessen Job laut (umgeschriebener) Antwort auf den Anteil wartet
  await signInAs(page, schoolEmail(testInfo, 'bea', 'budget'));
  const uploaded = await page.request.post(`${STUDYMATE_TEST_URL}/api/sheets?module=901`, {
    headers: { Origin: STUDYMATE_TEST_URL, 'Content-Type': 'application/octet-stream', 'X-Sheet-Name': 'Budget.txt' }, data: 'Blatt zum Budget',
  });
  expect(uploaded.status()).toBe(201);
  for (const [reason, text] of [
    ['user_budget', "Waiting – your share of today's AI budget is used up. StudyMate continues tomorrow."],
    ['budget', "Waiting – today's AI budget is used up. StudyMate continues tomorrow."],
  ]) {
    await page.route(isSheets, async (route) => {
      const response = await route.fetch();
      const body = await response.json();
      body.sheets = body.sheets.map((/** @type {any} */ sheet) => ({ ...sheet, job: { status: 'queued', error: reason, nextAttemptAt: tomorrow } }));
      await route.fulfill({ response, json: body });
    });
    await page.goto(`${STUDYMATE_TEST_URL}/module/901/files`);
    await expect(page.getByText(text)).toBeVisible();
    await page.unroute(isSheets);
  }
  await settle(page);
  await page.screenshot({ path: screenshotPath('privacy', `${testInfo.project.name}-sheet-user-budget.png`) });

  // Dashboard: KI-Aufgaben warten auf den Anteil der Person, die sie gestartet hat
  for (const [reason, text] of [
    ['user_budget', "The share of today's AI budget for the person who started this is used up. Writing continues tomorrow."],
    ['budget', "Today's budget for the AI is used up. Writing continues tomorrow."],
  ]) {
    await page.route(isModule, async (route) => {
      const response = await route.fetch();
      const body = await response.json();
      body.exercises = { ...body.exercises, state: 'waiting', objectivesDone: 1, objectivesTotal: 3, written: 8, error: reason, retryAt: tomorrow };
      await route.fulfill({ response, json: body });
    });
    await page.goto(`${STUDYMATE_TEST_URL}/module/901`);
    const section = page.getByRole('region', { name: 'Practice exercises' });
    await expect(section).toContainText(text);
    await page.unroute(isModule);
  }
  await settle(page);
  await page.screenshot({ path: screenshotPath('privacy', `${testInfo.project.name}-dashboard-user-budget.png`) });
  expect(errors, 'Konsolenfehler').toEqual([]);
});
