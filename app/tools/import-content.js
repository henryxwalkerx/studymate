// Spielt die festen Inhalte aller vorbereiteten Module ein: Multiple Choice, schriftliche Aufgaben
// und Begriffe, dazu die englische Fassung von Titel und Handlungszielen (Aufbau siehe
// tools/check-content.js und tools/check-translation.js). Einmal geschrieben, kosten sie im Betrieb
// nichts. Die Dateien liegen nicht im Repository: Sie beziehen sich auf Inhalte des Modulbaukastens.
// Gleicher Schlüssel aktualisiert eine Frage (Antworten bleiben gültig, auch bei einer Übersetzung).
// ziele/ und ki/ (ältere KI-Fragen, nur wenn diese Datenbank sie schon hat) sind freiwillig.
// Die Fragen gelten als geprüft: Ilario hat die Inhalte durchgesehen (20.12.2026).
//
// Aufruf: node tools/import-content.js <ordner mit fragen/ und fertig/>, z. B. ../local/inhalte/en
import fs from 'node:fs';
import path from 'node:path';
import { readConfig } from '../server/config.js';
import { migrate, openDatabase } from '../server/db.js';
import { MIGRATIONS } from '../server/migrations.js';
import { saveQuestions } from '../server/practice/questions.js';
import { saveContent, saveTranslation } from '../server/study/content.js';

const folder = process.argv[2];
if (!folder) {
  console.error('Aufruf: node tools/import-content.js <ordner mit fragen/ und fertig/>');
  process.exit(2);
}
const db = openDatabase(readConfig(process.env).dbFile);
migrate(db, MIGRATIONS);

/**
 * Ältere KI-Fragen: Schlüssel «ai:123-2:o1:q1», ein Satz pro Handlungsziel
 * @param {{ module: string, version: number, language: 'de' | 'en' }} set
 * @param {Array<import('../server/practice/questions.js').Question & { key: string }>} questions
 * @returns {number}
 */
function saveOlderQuestions({ module, version, language }, questions) {
  let saved = 0;
  const groups = Map.groupBy(questions, (question) => question.key.slice(0, question.key.lastIndexOf(':')));
  for (const [keyPrefix, group] of groups) {
    const known = group.filter((question) => db.prepare('SELECT 1 FROM question WHERE source_key = ? AND retired_at IS NULL').get(question.key));
    if (known.length === 0) continue;
    const items = known.map((question) => ({ ...question, key: question.key.slice(keyPrefix.length + 1) }));
    saved += saveQuestions(db, { source: 'ai', reviewed: true, keyPrefix, data: { module, version, language, questions: items } }).saved;
  }
  return saved;
}

let failed = 0;
const sum = { modules: 0, questions: 0, retired: 0, written: 0, terms: 0, translated: 0, older: 0 };
for (const file of fs.readdirSync(path.join(folder, 'fertig')).filter((name) => /^m\d{3}-v\d+\.json$/.test(name)).sort()) {
  try {
    /** @param {string} part */
    const read = (part) => JSON.parse(fs.readFileSync(path.join(folder, part, file), 'utf8'));
    const data = read('fragen');
    // Quelle «dev» und Schlüssel wie bisher: Gegebene Antworten und Stände bleiben erhalten
    const questions = saveQuestions(db, { source: 'dev', reviewed: true, keyPrefix: `dev:${data.module}-${data.version}`, data });
    const content = saveContent(db, read('fertig'));
    if (fs.existsSync(path.join(folder, 'ziele', file))) {
      saveTranslation(db, read('ziele'));
      sum.translated++;
    }
    if (fs.existsSync(path.join(folder, 'ki', file))) sum.older += saveOlderQuestions(data, read('ki'));
    sum.modules++;
    sum.questions += questions.saved;
    sum.retired += questions.retired;
    sum.written += content.written;
    sum.terms += content.terms;
  } catch (error) {
    failed++;
    console.error(`✗ ${file}: ${error instanceof Error ? error.message : error}`);
  }
}
db.close();
console.log(`${sum.modules} Module: ${sum.questions} Fragen (${sum.retired} zurückgezogen), ${sum.written} schriftliche Aufgaben, ${sum.terms} Begriffe, ${sum.translated} Modultexte auf Englisch, ${sum.older} ältere KI-Fragen${failed ? `, ${failed} Fehler` : ''}`);
process.exitCode = failed > 0 ? 1 : 0;
