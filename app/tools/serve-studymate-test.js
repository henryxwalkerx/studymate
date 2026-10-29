// Startet StudyMate für die Browser-Prüfung: frische Test-Datenbank und Outbox für
// Anmeldelinks in test-results/e2e/, festes Test-Secret, Port aus STUDYMATE_PORT.
import fs from 'node:fs';
import path from 'node:path';
import { readConfig } from '../server/config.js';
import { saveModule } from '../server/modules/store.js';
import { startServer } from '../server.js';
import { MODULE_901 } from '../test/fixtures/module-901.js';

export const E2E_DIR = path.resolve(import.meta.dirname, '..', 'test-results', 'e2e');

fs.rmSync(E2E_DIR, { recursive: true, force: true });
fs.mkdirSync(E2E_DIR, { recursive: true });

const config = readConfig({
  ...process.env,
  STUDYMATE_DB: path.join(E2E_DIR, 'studymate.db'),
  STUDYMATE_DEV_OUTBOX: path.join(E2E_DIR, 'outbox.jsonl'),
  BETTER_AUTH_SECRET: 'e2e-secret-only-for-automated-browser-tests-0123',
  // Synthetischer Katalog: 901 vorbereitet, 902 ohne Beschreibung, 903 ausserhalb des Pilots
  STUDYMATE_CATALOG: path.resolve(import.meta.dirname, '..', 'test', 'fixtures', 'catalog.json'),
});
const { server, origin, db } = await startServer(config);
saveModule(db, MODULE_901, { sourceFile: 'module-901.js', sourceSha256: 'test' });
console.log(`StudyMate (Test) läuft unter ${origin}`);

// Beenden mit Frist: offene Verbindungen schliessen, spätestens nach 2 s hart beenden
const stop = () => {
  server.close(() => process.exit(0));
  server.closeIdleConnections();
  setTimeout(() => {
    server.closeAllConnections();
    process.exit(0);
  }, 2_000).unref();
};
process.on('SIGHUP', stop);
process.on('SIGTERM', stop);
process.on('SIGINT', stop);
// Stirbt Playwright ohne Abmeldung, hängt dieser Prozess an PID 1: dann beenden
setInterval(() => {
  if (process.ppid === 1) stop();
}, 1_000).unref();
