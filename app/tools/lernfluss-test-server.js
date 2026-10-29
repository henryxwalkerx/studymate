// Startet den eingefrorenen Lernfluss mit synthetischen Daten für Tests, nie mit echten:
// 1. Der Code muss dem Soll-Stand entsprechen (ein veränderter Server könnte Daten falsch behandeln).
// 2. Der Temp-Ordner wird vor dem ersten Schreiben geprüft und immer absolut angegeben.
// 3. Erst wenn der Server genau diese Temp-Datei als «Deine Daten» meldet, gilt er als bereit.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { compareWithManifest } from './lernfluss-manifest.js';
import { LERNFLUSS_DIR, assertOutsideRealData } from './lernfluss-paths.js';
import { makeLernflussTestData } from './lernfluss-testdata.js';

const LERNFLUSS_PORTS = { first: 3000, last: 3010 };

/**
 * Prüft einen Testport: ganze Zahl 1024–65535 und nie einer der Lernfluss-Ports.
 * @param {string | number | undefined} value
 * @returns {number}
 */
export function validateTestPort(value) {
  const port = Number(value);
  if (value === undefined || value === '' || !Number.isInteger(port) || port < 1024 || port > 65_535) {
    throw new Error(`Ungültiger Testport: ${JSON.stringify(value)}`);
  }
  // Ein belegter Testport weicht bis zu 10 Ports nach oben aus; er darf nie in 3000–3010 landen
  if (port >= LERNFLUSS_PORTS.first - 10 && port <= LERNFLUSS_PORTS.last) {
    throw new Error(`Testport ${port} kollidiert mit den Ports von Lernfluss (${LERNFLUSS_PORTS.first}–${LERNFLUSS_PORTS.last}).`);
  }
  return port;
}

/** Legt einen frischen Temp-Ordner an, nachdem die Temp-Basis geprüft wurde. */
export function makeTestDir() {
  const base = fs.realpathSync(os.tmpdir());
  assertOutsideRealData(base);
  const dir = fs.mkdtempSync(path.join(base, 'lernfluss-test-'));
  assertOutsideRealData(dir);
  return dir;
}

/**
 * Startet einen Lernfluss-Prozess auf einer Datendatei (ohne zu warten).
 * @param {string} dataFile absoluter Pfad ausserhalb der echten Daten
 * @param {number} port
 */
export function spawnLernfluss(dataFile, port) {
  if (!path.isAbsolute(dataFile)) throw new Error(`Datendatei muss absolut sein: ${dataFile}`);
  assertOutsideRealData(dataFile);
  const child = spawn(process.execPath, [path.join(LERNFLUSS_DIR, 'server.js')], {
    cwd: path.dirname(dataFile),
    env: { ...process.env, LERNFLUSS_DATA: dataFile, PORT: String(validateTestPort(port)) },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  child.stdout?.on('data', (chunk) => (output += chunk));
  child.stderr?.on('data', (chunk) => (output += chunk));
  return { child, output: () => output };
}

/**
 * Wartet, bis Lernfluss seine Datendatei meldet, und prüft sie.
 * @param {{ child: import('node:child_process').ChildProcess, output: () => string }} server
 * @param {string} dataFile
 * @param {number} timeoutMs
 */
export async function waitForDataFile(server, dataFile, timeoutMs = 10_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const match = /Deine Daten: (.+)/.exec(server.output());
    if (match) {
      const reported = match[1].trim();
      if (path.resolve(reported) !== path.resolve(dataFile)) {
        server.child.kill('SIGKILL');
        throw new Error(`Abbruch: Lernfluss meldet die Datendatei ${reported}, erwartet war ${dataFile}.`);
      }
      return;
    }
    if (server.child.exitCode !== null) throw new Error(`Lernfluss hat sich beendet:\n${server.output()}`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  server.child.kill('SIGKILL');
  throw new Error('Lernfluss hat seine Datendatei nicht innerhalb der Frist gemeldet.');
}

/**
 * Prüft den Code, legt synthetische Daten an und startet Lernfluss darauf.
 * @param {number} port
 */
export async function startLernflussWithTestData(port) {
  const problems = compareWithManifest();
  if (problems.length > 0) {
    throw new Error(`Lernfluss-Code weicht vom Soll-Stand ab, Start verweigert:\n  ${problems.join('\n  ')}`);
  }
  const dir = makeTestDir();
  try {
    const dataFile = path.join(dir, 'sets.json');
    assertOutsideRealData(dataFile);
    fs.writeFileSync(dataFile, JSON.stringify(makeLernflussTestData(), null, 2));
    const server = spawnLernfluss(dataFile, port);
    await waitForDataFile(server, dataFile);
    return { ...server, dir, dataFile };
  } catch (error) {
    fs.rmSync(dir, { recursive: true, force: true });
    throw error;
  }
}
