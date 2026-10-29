// Startet node --test über alle Testdateien in test/ und bricht ab, wenn keine gefunden
// werden (sonst wäre ein falscher Glob «grün», ohne dass ein Test lief).
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const TEST_DIR = path.resolve(import.meta.dirname, '..', 'test');
const files = fs.readdirSync(TEST_DIR, { recursive: true, encoding: 'utf8' })
  .filter((rel) => /\.test\.(js|mjs)$/.test(rel))
  .map((rel) => path.join(TEST_DIR, rel))
  .sort();

if (files.length === 0) {
  console.error(`Keine Testdateien in ${TEST_DIR} gefunden.`);
  process.exit(1);
}

const result = spawnSync(process.execPath, ['--test', ...files], { stdio: 'inherit' });
process.exit(result.status ?? 1);
