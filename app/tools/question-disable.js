// Sperrt Fragen (z. B. nach einer Meldung): Sie kommen in keine neue Runde mehr; Antworten und
// Fortschritt bleiben, offene Meldungen gelten als erledigt. Läuft auch, während StudyMate läuft.
//
// Aufruf: npm run question:disable -- <id> [<id> …]
import fs from 'node:fs';
import { readConfig } from '../server/config.js';
import { migrate, openDatabase } from '../server/db.js';
import { MIGRATIONS } from '../server/migrations.js';
import { disableQuestion } from '../server/moderation.js';

const ids = process.argv.slice(2).map((value) => Number(value.replace(/^#/, '')));
if (ids.length === 0 || ids.some((id) => !Number.isSafeInteger(id) || id < 1)) {
  console.error('Aufruf: npm run question:disable -- <id> [<id> …]   (IDs aus npm run reports)');
  process.exit(2);
}

const config = readConfig(process.env);
// Eine fehlende Datenbank (vertippter Pfad) wird nicht still neu angelegt
if (!fs.existsSync(config.dbFile)) {
  console.error(`✗ Keine Datenbank unter ${config.dbFile}. Pfad prüfen (STUDYMATE_DB).`);
  process.exit(1);
}
const db = openDatabase(config.dbFile);
migrate(db, MIGRATIONS);
let missing = 0;
for (const id of ids) {
  const result = disableQuestion(db, id);
  if (!result.found) {
    missing++;
    console.error(`✗ #${id}: Diese Frage gibt es nicht.`);
  } else {
    console.log(`✓ #${id} ${result.alreadyRetired ? 'war schon gesperrt' : 'gesperrt'}${result.resolved ? `, ${result.resolved} Meldung${result.resolved === 1 ? '' : 'en'} erledigt` : ''}.`);
  }
}
db.close();
process.exitCode = missing > 0 ? 1 : 0;
