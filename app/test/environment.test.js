import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'node:test';
import { chromium } from '@playwright/test';

test('Node ist mindestens 24.15 (node:sqlite als Release Candidate)', () => {
  const [major, minor] = process.versions.node.split('.').map(Number);
  assert.ok(major > 24 || (major === 24 && minor >= 15), `Node ${process.versions.node}`);
});

test('Browser-Tests nutzen das eigene Chromium von Playwright, nicht das Chrome des Nutzers', () => {
  const executable = chromium.executablePath();
  assert.ok(fs.existsSync(executable), `Chromium fehlt: ${executable} (npx playwright install chromium)`);
  assert.ok(!executable.startsWith('/Applications/'), executable);
  assert.match(executable, /ms-playwright/);
});
