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
/** Erfundenes Modul mit zwei Fassungen (1 und 2, aktuell 2), ausserhalb der Reihe oben: für
 * Arbeitsblätter, die zu einer früheren Fassung gehören */
export const TWO_VERSION_MODULE = { number: '990', versions: [1, 2] };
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

// ---------- Arbeitsblätter (Schritt 10) ----------
// Ein Blatt geht in zwei KI-Aufrufen durch: «match» (welche Handlungsziele?) und «write» (Fragen
// schreiben). Steuerdateien pro Modul und Schritt, gleich wie oben:
// - M<Nummer>-sheet-<Schritt>.hold: Der Aufruf wartet, solange die Datei besteht (höchstens HOLD_MAX_MS).
// - M<Nummer>-sheet-<Schritt>.fail: Der nächste Aufruf scheitert einmal mit dem Code aus der Datei.
// - sheet-read.hold: Das lokale Lesen (Kindprozess server/sheets/read-worker.js) wartet, für alle
//   Blätter, höchstens READ_HOLD_MAX_MS (unter der Lesefrist des Servers von 60 s).
// - ai.off: Der Notschalter «KI aus» ist an, solange die Datei besteht (für alle Module).
// Die erfundene KI ordnet so zu: Text nach allen «Handlungsziel N» im Blatt (auch unbekannte, der
// Server filtert sie), ein Foto Ziel 2, ein PDF-Scan Ziel 3. Jeder Aufruf landet mit Art des Blocks
// und erster Zeile in M<Nummer>-sheet-calls.jsonl.

export const READ_HOLD_FILE = path.join(AI_CONTROL_DIR, 'sheet-read.hold');
/** Notschalter «KI aus» (wie STUDYMATE_AI_OFF=1), solange die Datei besteht: z. B. für Blätter,
 * die hochgeladen wurden, bevor die KI bereitstand */
export const AI_OFF_FILE = path.join(AI_CONTROL_DIR, 'ai.off');
export const READ_HOLD_MAX_MS = 45_000;
/** Was die erfundene KI einem Foto und einem gescannten PDF zuordnet */
export const FAKE_PHOTO_OBJECTIVES = [2];
export const FAKE_SCAN_OBJECTIVES = [3];

/** @typedef {'match' | 'write'} SheetStep */

/**
 * @param {string} module
 * @param {SheetStep} step
 * @param {'hold' | 'fail'} kind
 */
export const sheetControlFile = (module, step, kind) => path.join(AI_CONTROL_DIR, `M${module}-sheet-${step}.${kind}`);

/** @param {string} module */
export const sheetCallLog = (module) => path.join(AI_CONTROL_DIR, `M${module}-sheet-calls.jsonl`);

/**
 * Hält einen Schritt der Blätter dieses Moduls fest, bis releaseSheet() kommt.
 * @param {string} module
 * @param {SheetStep} step
 */
export function holdSheet(module, step) {
  fs.mkdirSync(AI_CONTROL_DIR, { recursive: true });
  fs.writeFileSync(sheetControlFile(module, step, 'hold'), '');
}

/**
 * @param {string} module
 * @param {SheetStep} step
 */
export function releaseSheet(module, step) {
  fs.rmSync(sheetControlFile(module, step, 'hold'), { force: true });
}

/**
 * Der nächste Aufruf dieses Schritts scheitert einmal.
 * @param {string} module
 * @param {SheetStep} step
 * @param {import('../server/ai/client.js').AiErrorCode} code
 */
export function failSheetOnce(module, step, code) {
  fs.mkdirSync(AI_CONTROL_DIR, { recursive: true });
  fs.writeFileSync(sheetControlFile(module, step, 'fail'), code);
}

/** Das lokale Lesen aller Blätter wartet, bis releaseReading() kommt */
export function holdReading() {
  fs.mkdirSync(AI_CONTROL_DIR, { recursive: true });
  fs.writeFileSync(READ_HOLD_FILE, '');
}

export function releaseReading() {
  fs.rmSync(READ_HOLD_FILE, { force: true });
}

/** Schaltet die KI des Test-Servers aus (Notschalter), bis aiOn() kommt */
export function aiOff() {
  fs.mkdirSync(AI_CONTROL_DIR, { recursive: true });
  fs.writeFileSync(AI_OFF_FILE, '');
}

export function aiOn() {
  fs.rmSync(AI_OFF_FILE, { force: true });
}

/**
 * Erste Zeile des Blatts, wie die erfundene KI sie sieht (Foto und Scan haben keinen Text).
 * @param {Record<string, any>} block Inhalt des Blatts, wie der Server ihn schickt
 */
export function sheetTitle(block) {
  if (block.type === 'image') return 'Foto';
  if (block.type === 'document') return 'PDF-Scan';
  const text = String(block.text ?? '').replace(/^<worksheet>\n?/, '').replace(/\n?<\/worksheet>$/, '');
  return text.split('\n').map((line) => line.trim()).find(Boolean) ?? '';
}

/**
 * Zuordnung der erfundenen KI (siehe oben).
 * @param {Record<string, any>} block
 * @returns {number[]}
 */
export function fakeSheetMatch(block) {
  if (block.type === 'image') return FAKE_PHOTO_OBJECTIVES;
  if (block.type === 'document') return FAKE_SCAN_OBJECTIVES;
  return [...String(block.text ?? '').matchAll(/Handlungsziel (\d+)/g)].map((match) => Number(match[1]));
}

/**
 * Fragen der erfundenen KI aus einem Blatt, der Reihe nach auf die Ziele verteilt. Die richtige
 * Option heisst immer «Richtige Blatt-Antwort …».
 * @param {string} title erste Zeile des Blatts
 * @param {number} count
 * @param {number[]} objectives
 */
export function fakeSheetQuestions(title, count, objectives) {
  return Array.from({ length: count }, (_, i) => {
    const n = i + 1;
    const objective = objectives[i % objectives.length];
    const wrong = [`Falsche Blatt-Antwort ${n}a`, `Falsche Blatt-Antwort ${n}b`, `Falsche Blatt-Antwort ${n}c`];
    const correct = n % 4;
    const options = [...wrong.slice(0, correct), `Richtige Blatt-Antwort ${n}`, ...wrong.slice(correct)];
    return {
      objective,
      prompt: `Blatt-Frage ${n} zu «${title}» (Handlungsziel ${objective}): Welche Aussage stimmt?`,
      options,
      correct,
      explanation: `Blatt-Erklärung zu Frage ${n}.`,
      hint: i % 2 === 0 ? `Blatt-Tipp zu Frage ${n}.` : null,
    };
  });
}

/**
 * @typedef {object} SheetCall
 * @property {SheetStep} step
 * @property {string} block Art des Blocks: text, image oder document
 * @property {string | null} mediaType
 * @property {boolean} realFile Bild oder PDF: Die Bytes sind wirklich ein JPEG bzw. PDF
 * @property {string} title erste Zeile des Blatts
 * @property {string} outcome «ok» oder der Fehlercode
 */

/**
 * KI-Aufrufe für Blätter dieses Moduls, ältester zuerst.
 * @param {string} module
 * @returns {SheetCall[]}
 */
export function sheetCalls(module) {
  const file = sheetCallLog(module);
  if (!fs.existsSync(file)) return [];
  return fs.readFileSync(file, 'utf8').trim().split('\n').filter(Boolean).map((line) => JSON.parse(line));
}
