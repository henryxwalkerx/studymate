import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'node:test';
import { chromium } from '@playwright/test';
import config from '../playwright.config.js';

test('Node ist mindestens 24.15 (node:sqlite als Release Candidate)', () => {
  const [major, minor] = process.versions.node.split('.').map(Number);
  assert.ok(major > 24 || (major === 24 && minor >= 15), `Node ${process.versions.node}`);
});

test('Browser-Tests nutzen das eigene Chromium von Playwright, nicht das Chrome des Nutzers', () => {
  const executable = chromium.executablePath();
  assert.ok(fs.existsSync(executable), `Chromium fehlt: ${executable} (npx playwright install chromium)`);
  assert.ok(!executable.startsWith('/Applications/'), executable);
  assert.match(executable, /ms-playwright/);

  // Die Konfiguration darf kein installiertes Chrome und keinen eigenen Browserpfad wählen
  const settings = [config.use ?? {}, ...(config.projects ?? []).map((project) => project.use ?? {})];
  for (const use of settings) {
    assert.equal(use.channel, undefined, 'kein channel (z. B. «chrome»)');
    assert.equal(use.launchOptions?.executablePath, undefined, 'kein executablePath');
    assert.ok(use.browserName === undefined || use.browserName === 'chromium', String(use.browserName));
  }
});

test('Testserver liegen nie auf den Ports von Lernfluss', () => {
  const servers = Array.isArray(config.webServer) ? config.webServer : [config.webServer];
  for (const server of servers) {
    const port = Number(new URL(String(server?.url)).port);
    assert.ok(port < 2990 || port > 3010, `Port ${port}`);
  }
});
