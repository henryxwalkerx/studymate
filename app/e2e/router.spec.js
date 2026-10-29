// Router-Sonderfälle (übernommen aus der Prüfung von Schritt 1 und 2): Query, Sprungmarken,
// fremde Origin, neuer Tab, Doppelklick, Zurück/Vor mit Fokus.
import { expect, test } from '@playwright/test';
import { LERNFLUSS_TEST_URL, STUDYMATE_TEST_URL } from '../playwright.config.js';

const BASE = STUDYMATE_TEST_URL;

/**
 * Fügt einen Link oben in <main> ein (ohne innerHTML, wegen Trusted Types).
 * @param {import('@playwright/test').Page} page
 * @param {Record<string, string>} attrs
 */
async function addLink(page, attrs) {
  await page.evaluate((attributes) => {
    const a = document.createElement('a');
    for (const [key, value] of Object.entries(attributes)) a.setAttribute(key, value);
    a.textContent = 'Testlink';
    a.id = 'test-link';
    a.style.display = 'inline-block';
    a.style.padding = '12px';
    document.getElementById('app')?.prepend(a);
  }, attrs);
}

/** @param {import('@playwright/test').Page} page */
function state(page) {
  return page.evaluate(() => ({
    url: location.pathname + location.search + location.hash,
    h1: document.querySelector('h1')?.textContent ?? null,
    active: document.activeElement?.tagName.toLowerCase() ?? null,
    historyLength: history.length,
    signInCurrent: document.querySelector('.topbar-signin')?.getAttribute('aria-current') ?? null,
  }));
}

test('Link mit Query: Seite wechselt, aria-current folgt, ein Verlaufseintrag', async ({ page }) => {
  await page.goto(`${BASE}/`);
  const before = await state(page);
  await addLink(page, { href: '/login?next=%2F' });
  await page.click('#test-link');
  const after = await state(page);
  expect(after.url).toBe('/login?next=%2F');
  expect(after.h1).toBe('Sign in');
  expect(after.signInCurrent).toBe('page');
  expect(after.historyLength).toBe(before.historyLength + 1);
});

test('Link mit Sprungmarke auf eine andere Seite behält die Sprungmarke', async ({ page }) => {
  await page.goto(`${BASE}/`);
  await addLink(page, { href: '/login#email' });
  await page.click('#test-link');
  expect((await state(page)).url).toBe('/login#email');
});

test('Sprungmarke auf derselben Seite zeichnet nicht neu: Eingabe und Meldung bleiben', async ({ page }) => {
  await page.goto(`${BASE}/login`);
  await page.getByRole('textbox', { name: 'School email' }).fill('max@gmail.com');
  await page.getByRole('button', { name: 'Send sign-in link' }).click();
  const alertBefore = await page.locator('#email-error').textContent();
  await addLink(page, { href: '#email' });
  await page.click('#test-link');
  await page.goBack();
  expect(await page.locator('#email').inputValue()).toBe('max@gmail.com');
  expect(await page.locator('#email-error').textContent()).toBe(alertBefore);
});

test('Link auf eine andere Origin wird nicht abgefangen', async ({ page }) => {
  await page.goto(`${BASE}/`);
  await addLink(page, { href: `${LERNFLUSS_TEST_URL}/` });
  await page.click('#test-link');
  await page.waitForURL(`${LERNFLUSS_TEST_URL}/`);
  expect(page.url()).toBe(`${LERNFLUSS_TEST_URL}/`);
});

test('Datei-Links werden nicht abgefangen', async ({ page }) => {
  await page.goto(`${BASE}/`);
  await addLink(page, { href: '/favicon.svg' });
  await page.click('#test-link');
  await page.waitForURL(`${BASE}/favicon.svg`);
});

test('target=_blank öffnet einen neuen Tab, die Seite bleibt', async ({ page }) => {
  await page.goto(`${BASE}/`);
  await addLink(page, { href: '/login', target: '_blank' });
  const [popup] = await Promise.all([page.waitForEvent('popup'), page.click('#test-link')]);
  await popup.waitForLoadState();
  expect(popup.url()).toBe(`${BASE}/login`);
  expect((await state(page)).url).toBe('/');
});

test('Ctrl/Cmd-Klick wird nicht abgefangen', async ({ page, context }) => {
  await page.goto(`${BASE}/`);
  const modifier = process.platform === 'darwin' ? 'Meta' : 'Control';
  const [opened] = await Promise.all([
    context.waitForEvent('page'),
    page.getByRole('link', { name: 'Sign in' }).click({ modifiers: [modifier] }),
  ]);
  await opened.waitForLoadState();
  expect((await state(page)).url).toBe('/');
});

test('Doppelklick auf «Sign in» erzeugt nur einen Verlaufseintrag', async ({ page }) => {
  await page.goto(`${BASE}/`);
  const before = await state(page);
  await page.getByRole('link', { name: 'Sign in' }).dblclick();
  const after = await state(page);
  expect(after.url).toBe('/login');
  expect(after.historyLength).toBe(before.historyLength + 1);
});

test('Zurück und Vor: richtige Seite, Fokus auf der h1, aria-current folgt', async ({ page }) => {
  await page.goto(`${BASE}/`);
  await page.getByRole('link', { name: 'Sign in' }).click();
  await page.goBack();
  const back = await state(page);
  expect(back.h1).toBe('Learn smarter for your IT modules.');
  expect(back.active).toBe('h1');
  expect(back.signInCurrent).toBeNull();
  await page.goForward();
  const forward = await state(page);
  expect(forward.h1).toBe('Sign in');
  expect(forward.active).toBe('h1');
  expect(forward.signInCurrent).toBe('page');
});

test('Prozentkodierter Pfad zeigt dieselbe Seite wie der Server (/%6Cogin = /login)', async ({ page }) => {
  const response = await page.goto(`${BASE}/%6Cogin`);
  expect(response?.status()).toBe(200);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Sign in');
});
