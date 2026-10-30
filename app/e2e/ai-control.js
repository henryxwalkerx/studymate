// Zweiter Test-Server mit einer erfundenen KI (tools/serve-studymate-ai-test.js): Ordner, Module
// und Steuerdateien an einer Stelle für Server und Browser-Tests. Die Tests legen Dateien an, der
// Server liest sie bei jedem KI-Aufruf:
// - M<Nummer>-o<Ziel>.hold: Der Aufruf für dieses Handlungsziel wartet, solange die Datei besteht
//   (höchstens HOLD_MAX_MS); so bleibt das Schreiben in einem bestimmten Zwischenstand stehen.
// - M<Nummer>-o<Ziel>.fail: Der nächste Aufruf für dieses Ziel scheitert einmal mit dem Fehlercode
//   aus der Datei (z. B. «refusal»); danach ist die Datei weg und der nächste Aufruf gelingt.
// - M<Nummer>.claimed: Das Modul gehört einem Test (jeder Test bekommt frische Module, denn
//   Übungen der KI gelten für alle Personen und bleiben bis zum Ende des Laufs).
import fs from 'node:fs';
import path from 'node:path';

export const AI_E2E_DIR = path.resolve(import.meta.dirname, '..', 'test-results', 'e2e-ai');
export const AI_CONTROL_DIR = path.join(AI_E2E_DIR, 'control');
export const AI_DB_FILE = path.join(AI_E2E_DIR, 'studymate.db');
export const AI_OUTBOX = path.join(AI_E2E_DIR, 'outbox.jsonl');
export const AI_CATALOG = path.join(AI_E2E_DIR, 'catalog.json');
/** Erfundene Module 910–989: Kopien von 901 (drei Handlungsziele) in Version 1, anfangs ohne Fragen */
export const AI_MODULES = { first: 910, last: 989, version: 1, title: 'Testmodul Netzwerkdienste mit KI-Übungen' };
/** Längste Wartezeit eines festgehaltenen Aufrufs: Ein abgebrochener Test blockiert den Runner nicht lange */
export const HOLD_MAX_MS = 90_000;

/**
 * @param {string} module z. B. «910»
 * @param {number} objective
 * @param {'hold' | 'fail'} kind
 */
export const controlFile = (module, objective, kind) => path.join(AI_CONTROL_DIR, `M${module}-o${objective}.${kind}`);

/**
 * Die erfundene KI liefert pro Handlungsziel acht Fragen. Die richtige Option heisst immer
 * «Richtige KI-Antwort …»; ihre Stelle wechselt, der Server mischt beim Üben ohnehin.
 * @param {string} module
 * @param {number} objective
 */
export function fakeQuestions(module, objective) {
  return Array.from({ length: 8 }, (_, i) => {
    const n = `${objective}.${i + 1}`;
    const wrong = [`Falsche KI-Antwort ${n}a`, `Falsche KI-Antwort ${n}b`, `Falsche KI-Antwort ${n}c`];
    const correct = i % 4;
    const options = [...wrong.slice(0, correct), `Richtige KI-Antwort ${n}`, ...wrong.slice(correct)];
    return {
      prompt: `KI-Frage ${n} zu M${module}: Welche Aussage zum Handlungsziel ${objective} stimmt?`,
      options,
      correct,
      explanation: `KI-Erklärung zu Frage ${n}.`,
      hint: i % 2 === 0 ? `KI-Tipp zu Frage ${n}.` : null,
    };
  });
}

/**
 * Hält die Aufrufe für ein Handlungsziel fest, bis release() kommt.
 * @param {string} module
 * @param {number} objective
 */
export function hold(module, objective) {
  fs.mkdirSync(AI_CONTROL_DIR, { recursive: true });
  fs.writeFileSync(controlFile(module, objective, 'hold'), '');
}

/**
 * @param {string} module
 * @param {number} objective
 */
export function release(module, objective) {
  fs.rmSync(controlFile(module, objective, 'hold'), { force: true });
}

/** Gibt alle festgehaltenen Aufrufe frei (nach jedem Test, auch wenn er scheitert) */
export function releaseAll() {
  if (!fs.existsSync(AI_CONTROL_DIR)) return;
  for (const file of fs.readdirSync(AI_CONTROL_DIR)) {
    if (file.endsWith('.hold')) fs.rmSync(path.join(AI_CONTROL_DIR, file), { force: true });
  }
}

/**
 * Der nächste Aufruf für dieses Handlungsziel scheitert einmal.
 * @param {string} module
 * @param {number} objective
 * @param {import('../server/ai/client.js').AiErrorCode} code
 */
export function failOnce(module, objective, code) {
  fs.mkdirSync(AI_CONTROL_DIR, { recursive: true });
  fs.writeFileSync(controlFile(module, objective, 'fail'), code);
}

/**
 * Reserviert ein unbenutztes Modul für den laufenden Test (auch über Projekte und Wiederholungen hinweg).
 * @returns {string}
 */
export function claimModule() {
  fs.mkdirSync(AI_CONTROL_DIR, { recursive: true });
  for (let n = AI_MODULES.first; n <= AI_MODULES.last; n++) {
    try {
      fs.writeFileSync(path.join(AI_CONTROL_DIR, `M${n}.claimed`), '', { flag: 'wx' });
      return String(n);
    } catch (error) {
      if (/** @type {NodeJS.ErrnoException} */ (error).code !== 'EEXIST') throw error;
    }
  }
  throw new Error(`Alle Testmodule ${AI_MODULES.first}–${AI_MODULES.last} sind vergeben; den KI-Test-Server neu starten.`);
}
