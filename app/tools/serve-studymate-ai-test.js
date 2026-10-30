// Startet StudyMate mit einer erfundenen KI für die Browser-Prüfung der Übungen (Schritt 8):
// frische Datenbank, Outbox für Anmeldelinks und Steuerordner in test-results/e2e-ai/, festes
// Test-Secret, Port aus STUDYMATE_PORT. Die echte Claude API wird nie aufgerufen: Der Ersatz
// liefert pro Handlungsziel acht feste Fragen und lässt sich über Dateien festhalten oder einmal
// scheitern lassen (siehe e2e/ai-control.js). Die Zustimmung von ICT-Berufsbildung gilt hier als
// eingetragen: Alle Module sind erfunden (Kopien des Testmoduls 901, keine echten Inhalte).
import fs from 'node:fs';
import path from 'node:path';
import { readConfig } from '../server/config.js';
import { AiError, MODEL, estimateCost } from '../server/ai/client.js';
import { saveModule } from '../server/modules/store.js';
import { startServer } from '../server.js';
import { MODULE_901 } from '../test/fixtures/module-901.js';
import {
  AI_CATALOG, AI_CONTROL_DIR, AI_DB_FILE, AI_E2E_DIR, AI_MODULES, AI_OUTBOX, HOLD_MAX_MS, controlFile, fakeQuestions,
} from '../e2e/ai-control.js';

/** @type {import('../server/ai/client.js').AiErrorCode[]} */
const ERROR_CODES = ['refusal', 'max_tokens', 'invalid_output', 'rate_limited', 'unavailable', 'rejected'];
/** Ratenlimit: Wartezeit laut «API» (der Job wartet mindestens 30 s, siehe server/ai/exercises.js) */
const RETRY_AFTER_MS = 1_000;

fs.rmSync(AI_E2E_DIR, { recursive: true, force: true });
fs.mkdirSync(AI_CONTROL_DIR, { recursive: true });

// Synthetischer Katalog nur mit den erfundenen Modulen
const numbers = Array.from({ length: AI_MODULES.last - AI_MODULES.first + 1 }, (_, i) => String(AI_MODULES.first + i));
fs.writeFileSync(AI_CATALOG, JSON.stringify({
  description: 'Erfundene Module für die Browser-Prüfung der KI-Übungen; keine echten Inhalte.',
  modules: numbers.map((number) => ({ number, version: AI_MODULES.version, title: AI_MODULES.title, pilot: true })),
}));

let stopping = false;
const sleep = (/** @type {number} */ ms) => new Promise((resolve) => {
  setTimeout(resolve, ms);
});

/**
 * Erfundene KI mit derselben Schnittstelle wie createAi (server/ai/client.js).
 * @type {import('../server/ai/client.js').Ai}
 */
const fakeAi = {
  async generate({ system, content, schema }) {
    const started = Date.now();
    const module = /Module M(\d{3}) /.exec(system)?.[1];
    const objective = Number(/learning objective (\d+):/.exec(typeof content === 'string' ? content : '')?.[1]);
    if (!module || !objective) throw new AiError('rejected');

    // Festgehalten: warten, bis der Test freigibt (oder höchstens HOLD_MAX_MS, oder der Server endet)
    const holdFile = controlFile(module, objective, 'hold');
    while (fs.existsSync(holdFile) && !stopping && Date.now() - started < HOLD_MAX_MS) await sleep(50);

    const tokens = { input: 2_400, output: 1_800, cacheRead: 1_900, cacheWrite: 0 };
    const meta = { model: MODEL, stopReason: 'end_turn', tokens, costUsd: estimateCost(MODEL, tokens), durationMs: Date.now() - started };
    const failFile = controlFile(module, objective, 'fail');
    if (fs.existsSync(failFile)) {
      const code = /** @type {import('../server/ai/client.js').AiErrorCode} */ (fs.readFileSync(failFile, 'utf8').trim());
      fs.rmSync(failFile, { force: true });
      if (!ERROR_CODES.includes(code)) throw new Error(`Unbekannter Fehlercode in ${failFile}: ${code}`);
      if (code === 'refusal' || code === 'max_tokens') throw new AiError(code, { ...meta, stopReason: code });
      throw new AiError(code, {}, code === 'rate_limited' ? RETRY_AFTER_MS : undefined);
    }
    return { ...meta, data: schema.parse({ questions: fakeQuestions(module, objective) }) };
  },
};

const config = readConfig({
  ...process.env,
  STUDYMATE_DB: AI_DB_FILE,
  STUDYMATE_DEV_OUTBOX: AI_OUTBOX,
  BETTER_AUTH_SECRET: 'e2e-secret-only-for-automated-browser-tests-0123',
  // Nie die echte KI, auch wenn im Terminal ein Key gesetzt ist: Der Ersatz kommt über startServer
  ANTHROPIC_API_KEY: '',
  STUDYMATE_AI_OFF: '',
  STUDYMATE_CATALOG: AI_CATALOG,
});
// Alle Browser-Tests kommen von 127.0.0.1: Limit pro IP höher (wie tools/serve-studymate-test.js).
// Budget hoch genug, dass der ganze Lauf nie pausiert (das Budget prüfen die API-Tests).
const { server, origin, db } = await startServer(config, {
  authClassLimit: 1_000,
  ai: fakeAi,
  aiSettings: { mbkConsent: true, off: false, dailyBudgetUsd: 1_000 },
});
for (const number of numbers) {
  saveModule(db, { ...MODULE_901, number, version: AI_MODULES.version, versionLabel: `${AI_MODULES.version}.0`, title: AI_MODULES.title },
    { sourceFile: `module-${number}.js`, sourceSha256: 'test' });
}
console.log(`StudyMate mit erfundener KI (Test) läuft unter ${origin}, Steuerordner ${path.relative(process.cwd(), AI_CONTROL_DIR)}`);

// Beenden mit Frist: festgehaltene Aufrufe lösen, Verbindungen schliessen, spätestens nach 2 s hart beenden
const stop = () => {
  stopping = true;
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
