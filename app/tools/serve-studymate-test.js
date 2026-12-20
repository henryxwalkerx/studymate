// Startet StudyMate für die Browser-Prüfung: frische Test-Datenbank und Outbox für
// Anmeldelinks in test-results/e2e/, festes Test-Secret, Port aus STUDYMATE_PORT.
// Daten: 901 mit 12 erfundenen Übungsfragen, schriftlichen Aufgaben und Begriffen, 904 vorbereitet, aber ohne Fragen.
import fs from 'node:fs';
import path from 'node:path';
import { readConfig } from '../server/config.js';
import { saveModule } from '../server/modules/store.js';
import { saveQuestions } from '../server/practice/questions.js';
import { saveContent } from '../server/study/content.js';
import { startServer } from '../server.js';
import { MODULE_901 } from '../test/fixtures/module-901.js';
import { QUESTIONS_901 } from '../test/fixtures/questions-901.js';
import { CONTENT_901 } from '../test/fixtures/content-901.js';

export const E2E_DIR = path.resolve(import.meta.dirname, '..', 'test-results', 'e2e');

fs.rmSync(E2E_DIR, { recursive: true, force: true });
fs.mkdirSync(E2E_DIR, { recursive: true });

const config = readConfig({
  ...process.env,
  // Nie echte Mails, auch wenn im Terminal ein Mailkonto gesetzt ist
  STUDYMATE_SMTP_HOST: '', STUDYMATE_SMTP_USER: '', STUDYMATE_SMTP_PASS: '', STUDYMATE_SMTP_FROM: '',
  STUDYMATE_PUBLIC_URL: '', STUDYMATE_PROXY_IP_HEADER: '', STUDYMATE_MODE: '',
  STUDYMATE_DB: path.join(E2E_DIR, 'studymate.db'),
  STUDYMATE_DEV_OUTBOX: path.join(E2E_DIR, 'outbox.jsonl'),
  BETTER_AUTH_SECRET: 'e2e-secret-only-for-automated-browser-tests-0123',
  // Die Browser-Prüfung ruft nie die echte KI auf, auch wenn im Terminal ein Key gesetzt ist
  ANTHROPIC_API_KEY: '',
  // Synthetischer Katalog: 901 vorbereitet, 902 ohne Beschreibung, 903 ausserhalb des Pilots
  STUDYMATE_CATALOG: path.resolve(import.meta.dirname, '..', 'test', 'fixtures', 'catalog.json'),
});
// Alle Browser-Tests kommen von 127.0.0.1 und legen viele Gäste an: Das Limit pro IP (sonst 60 pro
// Minute) ist hier höher. Den echten Grenzwert prüfen die API-Tests (test/auth-guards.test.js).
const { server, origin, db } = await startServer(config, { authClassLimit: 1_000, aiSettings: { moduleExercises: true } });
saveModule(db, MODULE_901, { sourceFile: 'module-901.js', sourceSha256: 'test' });
saveModule(db, { ...MODULE_901, number: '904', version: 1, versionLabel: '1.0', title: 'Testmodul Zweitmodul' },
  { sourceFile: 'module-904.js', sourceSha256: 'test' });
saveQuestions(db, { source: 'dev', reviewed: false, keyPrefix: 'test:901-2', data: QUESTIONS_901 });
saveContent(db, CONTENT_901);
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
