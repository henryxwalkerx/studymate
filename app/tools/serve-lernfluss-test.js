// Startet den eingefrorenen Lernfluss mit synthetischen Testdaten für die Browser-Prüfung.
// Code-Prüfung, Temp-Ordner und Datenpfad wie in lernfluss-test-server.js; echte Daten nie.
// Port über LERNFLUSS_TEST_PORT (Pflicht, nie 2990–3010).
import fs from 'node:fs';
import { startLernflussWithTestData, validateTestPort } from './lernfluss-test-server.js';

const port = validateTestPort(process.env.LERNFLUSS_TEST_PORT);
const server = await startLernflussWithTestData(port);
// Geschlossene Ausgabe (z. B. beim Abbruch von Playwright) darf das Aufräumen nicht verhindern
process.stdout.on('error', () => {});
process.stderr.on('error', () => {});
server.child.stdout?.pipe(process.stdout);
server.child.stderr?.pipe(process.stderr);
process.on('exit', () => fs.rmSync(server.dir, { recursive: true, force: true }));

const stop = () => server.child.kill('SIGTERM');
process.on('SIGTERM', stop);
process.on('SIGINT', stop);
process.on('SIGHUP', stop);
// Stirbt Playwright ohne Abmeldung, hängt dieser Prozess an PID 1: dann aufräumen
setInterval(() => {
  if (process.ppid === 1) stop();
}, 1_000).unref();

server.child.on('exit', (code) => {
  fs.rmSync(server.dir, { recursive: true, force: true });
  process.exit(code ?? 0);
});
