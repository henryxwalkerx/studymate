// Browser-Prüfung mit dem eigenen Chromium von Playwright (nie mit dem Chrome des Nutzers).
// «phone» entspricht 375 px Handybreite, «desktop» 1440 px.
import { defineConfig } from '@playwright/test';

export const LERNFLUSS_TEST_URL = 'http://127.0.0.1:4790';
export const STUDYMATE_TEST_URL = 'http://127.0.0.1:4791';
/** Zweiter StudyMate-Server mit erfundener KI (Übungen, Schritt 8); der erste bleibt ohne KI */
export const STUDYMATE_AI_TEST_URL = 'http://127.0.0.1:4792';

export default defineConfig({
  testDir: './e2e',
  globalSetup: './e2e/global-setup.js',
  outputDir: './test-results/artifacts',
  reporter: [['list'], ['html', { outputFolder: 'playwright-report', open: 'never' }]],
  fullyParallel: false,
  workers: 1,
  timeout: 60_000,
  use: {
    colorScheme: 'light',
    trace: 'retain-on-failure',
  },
  projects: [
    {
      name: 'phone',
      use: {
        browserName: 'chromium',
        viewport: { width: 375, height: 812 },
        deviceScaleFactor: 2,
        isMobile: true,
        hasTouch: true,
      },
    },
    {
      name: 'desktop',
      use: { browserName: 'chromium', viewport: { width: 1440, height: 900 } },
    },
  ],
  webServer: [
    {
      command: 'node tools/serve-lernfluss-test.js',
      url: `${LERNFLUSS_TEST_URL}/api/ping`,
      env: { LERNFLUSS_TEST_PORT: '4790' },
      reuseExistingServer: false,
      gracefulShutdown: { signal: 'SIGTERM', timeout: 5_000 },
    },
    {
      command: 'node tools/serve-studymate-test.js',
      url: `${STUDYMATE_TEST_URL}/`,
      env: { STUDYMATE_PORT: '4791' },
      reuseExistingServer: false,
      gracefulShutdown: { signal: 'SIGTERM', timeout: 5_000 },
    },
    {
      command: 'node tools/serve-studymate-ai-test.js',
      url: `${STUDYMATE_AI_TEST_URL}/`,
      env: { STUDYMATE_PORT: '4792' },
      reuseExistingServer: false,
      gracefulShutdown: { signal: 'SIGTERM', timeout: 5_000 },
    },
  ],
});
