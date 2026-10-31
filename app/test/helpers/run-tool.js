// Startet Werkzeuge aus tools/ als eigene Prozesse (wie «npm run …»), nur mit den Einstellungen des
// Tests: Die Umgebung des Terminals wird nicht vererbt (kein STUDYMATE_* von aussen, kein API-Key),
// und STUDYMATE_DB muss im Temp-Ordner liegen. So erreicht kein Test die echte Datenbank.
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

const APP_DIR = path.resolve(import.meta.dirname, '..', '..');
const TEMP_DIR = fs.realpathSync(os.tmpdir());

/**
 * @param {string} script Dateiname in tools/, z. B. 'reports.js'
 * @param {string[]} args
 * @param {Record<string, string>} env mindestens STUDYMATE_DB (im Temp-Ordner)
 * @returns {Promise<{ code: number | null, stdout: string, stderr: string }>}
 */
export function runTool(script, args, env) {
  const db = env.STUDYMATE_DB ?? '';
  if (!path.resolve(db).startsWith(`${TEMP_DIR}${path.sep}`)) throw new Error(`Werkzeuge laufen in Tests nur auf Temp-Datenbanken, nicht auf «${db}»`);
  return new Promise((resolve) => {
    execFile(process.execPath, [path.join(APP_DIR, 'tools', script), ...args], {
      cwd: APP_DIR,
      env: { PATH: process.env.PATH ?? '', HOME: process.env.HOME ?? '', ...env },
      timeout: 30_000,
    }, (error, stdout, stderr) => {
      const code = error ? (typeof error.code === 'number' ? error.code : null) : 0;
      resolve({ code, stdout, stderr });
    });
  });
}

/**
 * Ein gerade freier Port an 127.0.0.1
 * @returns {Promise<number>}
 */
export function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      const port = typeof address === 'object' && address ? address.port : 0;
      server.close(() => resolve(port));
    });
  });
}

/**
 * Belegt einen Port (wie ein laufendes StudyMate), bis close() kommt.
 * @param {number} port
 * @returns {Promise<{ close: () => Promise<void> }>}
 */
export function occupyPort(port) {
  return new Promise((resolve, reject) => {
    const server = net.createServer((socket) => socket.destroy());
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => resolve({ close: () => new Promise((done) => server.close(() => done(undefined))) }));
  });
}
