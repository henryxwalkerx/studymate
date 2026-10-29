// Lädt Entwicklungsfragen («Development test questions – not reviewed») in die lokale Datenbank.
// Die Fragen liegen in ../local/dev-questions/ und nicht im Repository: Sie beziehen sich auf
// Inhalte des Modulbaukastens. Im Betrieb (STUDYMATE_MODE=production) verweigert der Befehl.
// Gleicher Schlüssel aktualisiert eine Frage (Antworten bleiben gültig); fehlt eine, wird sie
// zurückgezogen. Die Modulbeschreibung muss vorher importiert sein (tools/import-module.js).
//
// Aufruf: node tools/seed-dev-questions.js <datei.json> [<datei.json> …]
import fs from 'node:fs';
import path from 'node:path';
import { readConfig } from '../server/config.js';
import { migrate, openDatabase } from '../server/db.js';
import { MIGRATIONS } from '../server/migrations.js';
import { saveQuestions } from '../server/practice/questions.js';

const config = readConfig(process.env);
if (config.mode === 'production') {
  console.error('Entwicklungsfragen gibt es im Betrieb nicht (STUDYMATE_MODE=production).');
  process.exit(1);
}
const files = process.argv.slice(2);
if (files.length === 0) {
  console.error('Aufruf: node tools/seed-dev-questions.js <datei.json> [<datei.json> …]');
  process.exit(2);
}

const db = openDatabase(config.dbFile);
migrate(db, MIGRATIONS);
let failed = 0;
for (const file of files) {
  try {
    const data = JSON.parse(fs.readFileSync(file, 'utf8'));
    const { saved, retired } = saveQuestions(db, { source: 'dev', reviewed: false, keyPrefix: `dev:${data.module}-${data.version}`, data });
    console.log(`✓ M${data.module} V${data.version}: ${saved} Entwicklungsfragen${retired ? `, ${retired} zurückgezogen` : ''}`);
  } catch (error) {
    failed++;
    console.error(`✗ ${path.basename(file)}: ${error instanceof Error ? error.message : error}`);
  }
}
db.close();
process.exitCode = failed > 0 ? 1 : 0;
