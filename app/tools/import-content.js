// Spielt die festen Inhalte aller vorbereiteten Module ein: Multiple Choice, schriftliche Aufgaben
// und Begriffe (Aufbau siehe tools/check-content.js). Einmal geschrieben, kosten sie im Betrieb
// nichts. Die Dateien liegen nicht im Repository: Sie beziehen sich auf Inhalte des Modulbaukastens.
// Gleicher Schlüssel aktualisiert eine Frage (Antworten bleiben gültig).
//
// Aufruf: node tools/import-content.js <ordner mit fragen/ und fertig/>
import fs from 'node:fs';
import path from 'node:path';
import { readConfig } from '../server/config.js';
import { migrate, openDatabase } from '../server/db.js';
import { MIGRATIONS } from '../server/migrations.js';
import { saveQuestions } from '../server/practice/questions.js';
import { saveContent } from '../server/study/content.js';

const folder = process.argv[2];
if (!folder) {
  console.error('Aufruf: node tools/import-content.js <ordner mit fragen/ und fertig/>');
  process.exit(2);
}
const db = openDatabase(readConfig(process.env).dbFile);
migrate(db, MIGRATIONS);
let failed = 0;
const sum = { modules: 0, questions: 0, retired: 0, written: 0, terms: 0 };
for (const file of fs.readdirSync(path.join(folder, 'fertig')).filter((name) => /^m\d{3}-v\d+\.json$/.test(name)).sort()) {
  try {
    /** @param {string} part */
    const read = (part) => JSON.parse(fs.readFileSync(path.join(folder, part, file), 'utf8'));
    const data = read('fragen');
    // Quelle «dev» und Schlüssel wie bisher: Gegebene Antworten und Stände bleiben erhalten
    const questions = saveQuestions(db, { source: 'dev', reviewed: false, keyPrefix: `dev:${data.module}-${data.version}`, data });
    const content = saveContent(db, read('fertig'));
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
console.log(`${sum.modules} Module: ${sum.questions} Fragen (${sum.retired} zurückgezogen), ${sum.written} schriftliche Aufgaben, ${sum.terms} Begriffe${failed ? `, ${failed} Fehler` : ''}`);
process.exitCode = failed > 0 ? 1 : 0;
