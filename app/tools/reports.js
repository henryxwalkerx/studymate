// Zeigt die offenen Meldungen zu Fragen («Report a problem»), meiste zuerst. Sperren:
// npm run question:disable -- <id>
//
// Aufruf: npm run reports
import fs from 'node:fs';
import { readConfig } from '../server/config.js';
import { migrate, openDatabase } from '../server/db.js';
import { MIGRATIONS } from '../server/migrations.js';
import { safeLogText } from '../server/log-safe.js';
import { openReports } from '../server/moderation.js';

const config = readConfig(process.env);
// Eine fehlende Datenbank (vertippter Pfad) wird nicht still neu angelegt
if (!fs.existsSync(config.dbFile)) {
  console.error(`✗ Keine Datenbank unter ${config.dbFile}. Pfad prüfen (STUDYMATE_DB).`);
  process.exit(1);
}
const db = openDatabase(config.dbFile);
migrate(db, MIGRATIONS);
const reports = openReports(db);
db.close();

if (reports.length === 0) {
  console.log('Keine offenen Meldungen.');
} else {
  const reasonText = { wrong_answer: 'Antwort falsch', unclear: 'unklar', other: 'anderes' };
  for (const item of reports) {
    const reasons = Object.entries(item.reasons).filter(([, n]) => n > 0)
      .map(([reason, n]) => `${n}× ${reasonText[/** @type {keyof typeof reasonText} */ (reason)]}`).join(', ');
    // Steuerzeichen entschärfen: Ein Fragetext darf das Terminal nicht verändern
    const clean = safeLogText(item.prompt);
    const prompt = clean.length > 90 ? `${clean.slice(0, 87)}…` : clean;
    console.log(`#${item.questionId}  M${item.module} V${item.version} HZ ${item.objective}  ${item.source}${item.retired ? ' (schon gesperrt)' : ''}`);
    console.log(`    ${item.reports} Meldung${item.reports === 1 ? '' : 'en'}: ${reasons}; zuletzt ${item.lastAt.slice(0, 16).replace('T', ' ')} UTC`);
    console.log(`    «${prompt}»`);
  }
  console.log(`\n${reports.length} Frage${reports.length === 1 ? '' : 'n'} mit offenen Meldungen. Sperren: npm run question:disable -- <id>`);
}
