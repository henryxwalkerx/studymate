// Startet StudyMate mit einer erfundenen KI für die Browser-Prüfung der Übungen (Schritt 8) und
// der Arbeitsblätter (Schritt 10): frische Datenbank, Outbox für Anmeldelinks und Steuerordner in
// test-results/e2e-ai/, festes Test-Secret, Port aus STUDYMATE_PORT. Die echte Claude API wird nie
// aufgerufen: Der Ersatz liefert pro Handlungsziel acht feste Fragen, ordnet Blätter nach festen
// Regeln zu und schreibt Fragen daraus; jeder Aufruf lässt sich über Dateien festhalten oder einmal
// scheitern lassen (siehe e2e/ai-control.js). Auch das lokale Lesen der Blätter lässt sich
// festhalten. Die Zustimmung von ICT-Berufsbildung gilt hier als eingetragen: Alle Module sind
// erfunden (Kopien des Testmoduls 901, keine echten Inhalte).
import fs from 'node:fs';
import { createRequire, syncBuiltinESMExports } from 'node:module';
import path from 'node:path';
import { readConfig } from '../server/config.js';
import { AiError, MODEL, estimateCost } from '../server/ai/client.js';
import { saveModule } from '../server/modules/store.js';
import { startServer } from '../server.js';
import { MODULE_901 } from '../test/fixtures/module-901.js';
import {
  AI_CATALOG, AI_CONTROL_DIR, AI_DB_FILE, AI_E2E_DIR, AI_MODULES, AI_OFF_FILE, AI_OUTBOX, HOLD_MAX_MS, READ_HOLD_FILE, READ_HOLD_MAX_MS,
  TWO_VERSION_MODULE, controlFile, fakeQuestions, fakeSheetMatch, fakeSheetQuestions, sheetCallLog, sheetControlFile, sheetTitle,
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
  modules: [
    ...numbers.map((number) => ({ number, version: AI_MODULES.version, title: AI_MODULES.title, pilot: true })),
    { number: TWO_VERSION_MODULE.number, version: Math.max(...TWO_VERSION_MODULE.versions), title: AI_MODULES.title, pilot: true },
  ],
}));

let stopping = false;
const sleep = (/** @type {number} */ ms) => new Promise((resolve) => {
  setTimeout(resolve, ms);
});

/**
 * Wartet, solange die Steuerdatei besteht (höchstens maxMs, oder bis der Server endet).
 * @param {string} file
 * @param {number} started
 * @param {number} [maxMs]
 */
async function waitWhileHeld(file, started, maxMs = HOLD_MAX_MS) {
  while (fs.existsSync(file) && !stopping && Date.now() - started < maxMs) await sleep(50);
}

/**
 * Scheitert einmal mit dem Code aus der Steuerdatei, wenn es sie gibt (danach ist sie weg).
 * @param {string} file
 * @param {import('../server/ai/client.js').CallMeta} meta
 */
function failIfAsked(file, meta) {
  if (!fs.existsSync(file)) return;
  const code = /** @type {import('../server/ai/client.js').AiErrorCode} */ (fs.readFileSync(file, 'utf8').trim());
  fs.rmSync(file, { force: true });
  if (!ERROR_CODES.includes(code)) throw new Error(`Unbekannter Fehlercode in ${file}: ${code}`);
  if (code === 'refusal' || code === 'max_tokens') throw new AiError(code, { ...meta, stopReason: code });
  throw new AiError(code, {}, code === 'rate_limited' ? RETRY_AFTER_MS : undefined);
}

/**
 * Stimmen die Bytes eines Bild- oder PDF-Blocks mit der angegebenen Art überein?
 * @param {Record<string, any>} block
 */
function realFile(block) {
  if (block.type !== 'image' && block.type !== 'document') return false;
  const bytes = Buffer.from(String(block.source?.data ?? ''), 'base64');
  if (block.type === 'image') return block.source?.media_type === 'image/jpeg' && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
  return block.source?.media_type === 'application/pdf' && bytes.subarray(0, 5).toString('latin1') === '%PDF-';
}

/**
 * Ein Aufruf für ein Arbeitsblatt: Inhalt [Blatt, Anweisung] wie in server/sheets/process.js.
 * @param {string} module
 * @param {Array<Record<string, any>>} content
 * @param {import('zod').ZodType<any>} schema
 * @param {number} started
 */
async function sheetCall(module, content, schema, started) {
  const [block, instruction] = content;
  const text = String(instruction?.text ?? '');
  const write = /^Write (\d+) questions from this worksheet, spread over these learning objectives: ([\d, ]+)\./.exec(text);
  /** @type {import('../e2e/ai-control.js').SheetStep | null} */
  const step = text.startsWith('Which learning objectives') ? 'match' : write ? 'write' : null;
  if (!step || !block || content.length !== 2) throw new AiError('rejected');
  /** @type {import('../e2e/ai-control.js').SheetCall} */
  const call = {
    step, block: String(block.type), mediaType: block.source?.media_type ?? null, realFile: realFile(block), title: sheetTitle(block), outcome: 'ok',
  };
  const log = () => fs.appendFileSync(sheetCallLog(module), `${JSON.stringify(call)}\n`);

  await waitWhileHeld(sheetControlFile(module, step, 'hold'), started);
  const meta = fakeMeta(started);
  try {
    failIfAsked(sheetControlFile(module, step, 'fail'), meta);
  } catch (error) {
    call.outcome = error instanceof AiError ? error.code : 'error';
    log();
    throw error;
  }
  log();
  if (step === 'match') return { ...meta, data: schema.parse({ objectives: fakeSheetMatch(block) }) };
  const count = Number(write?.[1]);
  const objectives = String(write?.[2]).split(',').map((value) => Number(value.trim()));
  return { ...meta, data: schema.parse({ questions: fakeSheetQuestions(call.title, count, objectives) }) };
}

/**
 * Feste Angaben zu Modell, Tokens und Kosten eines erfundenen Aufrufs.
 * @param {number} started
 * @returns {import('../server/ai/client.js').CallMeta}
 */
function fakeMeta(started) {
  const tokens = { input: 2_400, output: 1_800, cacheRead: 1_900, cacheWrite: 0 };
  return { model: MODEL, stopReason: 'end_turn', tokens, costUsd: estimateCost(MODEL, tokens), durationMs: Date.now() - started };
}

/**
 * Erfundene KI mit derselben Schnittstelle wie createAi (server/ai/client.js).
 * @type {import('../server/ai/client.js').Ai}
 */
const fakeAi = {
  async generate({ system, content, schema }) {
    const started = Date.now();
    const module = /Module M(\d{3}) /.exec(system)?.[1];
    if (!module) throw new AiError('rejected');
    // Arbeitsblatt: Inhalt als Liste von Blöcken
    if (Array.isArray(content)) return sheetCall(module, content, schema, started);

    const objective = Number(/learning objective (\d+):/.exec(content)?.[1]);
    if (!objective) throw new AiError('rejected');
    // Festgehalten: warten, bis der Test freigibt (oder höchstens HOLD_MAX_MS, oder der Server endet)
    await waitWhileHeld(controlFile(module, objective, 'hold'), started);
    const meta = fakeMeta(started);
    failIfAsked(controlFile(module, objective, 'fail'), meta);
    return { ...meta, data: schema.parse({ questions: fakeQuestions(module, objective) }) };
  },
};

// Lokales Lesen festhalten: Der Server liest jedes Blatt in einem Kindprozess (server/sheets/read.js,
// fork von read-worker.js). Solange READ_HOLD_FILE besteht, bekommt der Kindprozess seinen Auftrag
// erst später; das Blatt bleibt so sichtbar im Zustand «reading». Nur hier im Test-Server: fork wird
// ersetzt und an die ES-Module weitergereicht (syncBuiltinESMExports), alles andere läuft unverändert.
const childProcess = createRequire(import.meta.url)('node:child_process');
const realFork = childProcess.fork;
childProcess.fork = function fork(/** @type {any[]} */ ...args) {
  const child = realFork.apply(this, /** @type {any} */ (args));
  if (!String(args[0]).endsWith(`${path.sep}read-worker.js`)) return child;
  const send = child.send.bind(child);
  child.send = (/** @type {any[]} */ ...message) => {
    const started = Date.now();
    void waitWhileHeld(READ_HOLD_FILE, started, READ_HOLD_MAX_MS).then(() => {
      if (child.connected) send(.../** @type {[any]} */ (message));
    });
    return true;
  };
  return child;
};
syncBuiltinESMExports();

const config = readConfig({
  ...process.env,
  // Nie echte Mails, auch wenn im Terminal ein Mailkonto gesetzt ist
  STUDYMATE_SMTP_HOST: '', STUDYMATE_SMTP_USER: '', STUDYMATE_SMTP_PASS: '', STUDYMATE_SMTP_FROM: '',
  STUDYMATE_PUBLIC_URL: '', STUDYMATE_PROXY_IP_HEADER: '', STUDYMATE_MODE: '',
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
const { server, origin, db, aiSettings } = await startServer(config, {
  authClassLimit: 1_000,
  ai: fakeAi,
  aiSettings: { mbkConsent: true, off: false, dailyBudgetUsd: 1_000, moduleExercises: true },
});
// Notschalter «KI aus» steuerbar: an, solange AI_OFF_FILE besteht (Server und Jobs lesen dasselbe Objekt)
Object.defineProperty(aiSettings, 'off', { get: () => fs.existsSync(AI_OFF_FILE), enumerable: true, configurable: true });
for (const number of numbers) {
  saveModule(db, { ...MODULE_901, number, version: AI_MODULES.version, versionLabel: `${AI_MODULES.version}.0`, title: AI_MODULES.title },
    { sourceFile: `module-${number}.js`, sourceSha256: 'test' });
}
for (const version of TWO_VERSION_MODULE.versions) {
  saveModule(db, { ...MODULE_901, number: TWO_VERSION_MODULE.number, version, versionLabel: `${version}.0`, title: AI_MODULES.title },
    { sourceFile: `module-${TWO_VERSION_MODULE.number}-${version}.js`, sourceSha256: 'test' });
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
