// Startet den eingefrorenen Lernfluss mit synthetischen Testdaten für die Browser-Prüfung.
// Der Datenordner ist ein frisches Temp-Verzeichnis; echte Daten werden nie verwendet.
// Port über LERNFLUSS_TEST_PORT (Standard 4790, ausserhalb von 3000–3010).
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { LERNFLUSS_DIR, assertOutsideRealData } from './lernfluss-paths.js';
import { makeLernflussTestData } from './lernfluss-testdata.js';

const port = Number(process.env.LERNFLUSS_TEST_PORT ?? 4790);
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lernfluss-e2e-'));
const dataFile = path.join(dir, 'sets.json');
assertOutsideRealData(dataFile);
fs.writeFileSync(dataFile, JSON.stringify(makeLernflussTestData(), null, 2));

const child = spawn(process.execPath, [path.join(LERNFLUSS_DIR, 'server.js')], {
  cwd: dir,
  env: { ...process.env, LERNFLUSS_DATA: dataFile, PORT: String(port) },
  stdio: 'inherit',
});

const stop = () => child.kill('SIGTERM');
process.on('SIGTERM', stop);
process.on('SIGINT', stop);
child.on('exit', (code) => {
  fs.rmSync(dir, { recursive: true, force: true });
  process.exit(code ?? 0);
});
