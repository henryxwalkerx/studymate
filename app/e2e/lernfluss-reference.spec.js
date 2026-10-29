// Referenzlauf für den eingefrorenen Lernfluss mit synthetischen Testdaten.
// Er zeigt, dass Lernfluss unverändert läuft. Tippziele unter 44 px werden nur
// protokolliert, weil Lernfluss bewusst nicht mehr geändert wird.
import { expect, test } from '@playwright/test';
import { LERNFLUSS_TEST_URL } from '../playwright.config.js';
import { NET_SET_ID } from '../tools/lernfluss-testdata.js';
import { collectPageErrors, screenshotPath, settle, smallTapTargets, widthsFor, widthsWithOverflow } from './layout-checks.js';

const VIEWS = [
  { name: 'home', hash: '#/', ready: 'Netzwerk-Grundlagen (Test)' },
  { name: 'set', hash: `#/set/${NET_SET_ID}`, ready: 'Netzwerk-Grundlagen (Test)' },
  { name: 'editor', hash: `#/set/${NET_SET_ID}/edit`, ready: 'Speichern' },
  { name: 'learn', hash: `#/set/${NET_SET_ID}/learn`, ready: 'Netzwerk-Grundlagen (Test)' },
];

for (const view of VIEWS) {
  test(`Lernfluss «${view.name}»: läuft, keine Scrollleiste, keine Konsolenfehler`, async ({ page }, testInfo) => {
    const errors = collectPageErrors(page);
    await page.goto(`${LERNFLUSS_TEST_URL}/${view.hash}`);
    await expect(page.getByText(view.ready).first()).toBeVisible();
    await settle(page);

    await page.screenshot({
      path: screenshotPath('lernfluss', `${testInfo.project.name}-${view.name}.png`),
      fullPage: true,
    });

    expect(await widthsWithOverflow(page, widthsFor(testInfo.project.name)), 'Breiten mit horizontaler Scrollleiste').toEqual([]);

    const small = await smallTapTargets(page);
    await testInfo.attach('tippziele-unter-44px.json', {
      body: JSON.stringify(small, null, 2),
      contentType: 'application/json',
    });
    testInfo.annotations.push({ type: 'Tippziele < 44 px (nur protokolliert)', description: String(small.length) });

    expect(errors, 'Konsolenfehler').toEqual([]);
  });
}
