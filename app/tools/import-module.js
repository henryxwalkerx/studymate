// Importiert lokale Modulbeschreibungen (PDF «Modulidentifikation» aus dem Modulbaukasten)
// in die StudyMate-Datenbank. Bis zur schriftlichen Zustimmung von ICT-Berufsbildung nur zum
// Eigengebrauch: Die PDFs liegen in ../local/, der automatische Abruf ist nicht eingebaut.
// Angenommen wird nur, was zum Pilot passt: Nummer im Katalog, deutsche Fassung und genau die
// Version, die für Informatiker/in EFZ 2021 gilt (nicht automatisch die höchste).
//
// Aufruf: node tools/import-module.js <pdf> [<pdf> …]
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { readConfig } from '../server/config.js';
import { migrate, openDatabase } from '../server/db.js';
import { MIGRATIONS } from '../server/migrations.js';
import { loadCatalog } from '../server/modules/catalog.js';
import { extractPdfPages, parseModuleText } from '../server/modules/parse.js';
import { saveModule } from '../server/modules/store.js';

const files = process.argv.slice(2);
if (files.length === 0) {
  console.error('Aufruf: node tools/import-module.js <pdf> [<pdf> …]');
  process.exit(2);
}

const config = readConfig(process.env);
const catalog = loadCatalog(config.catalogFile);
if (catalog.size === 0) {
  console.error(`Kein Modulkatalog gefunden (${config.catalogFile}). Zuerst: node tools/build-catalog.js`);
  process.exit(1);
}
const db = openDatabase(config.dbFile);
migrate(db, MIGRATIONS);

let failed = 0;
for (const file of files) {
  const name = path.basename(file);
  try {
    const bytes = fs.readFileSync(file);
    const module = parseModuleText(await extractPdfPages(new Uint8Array(bytes)));
    const entry = catalog.get(module.number);
    if (!entry) throw new Error(`M${module.number} steht nicht im Katalog.`);
    if (module.language !== 'de') throw new Error(`Sprache ${module.language}: Für den Pilot nur deutsche Fassungen.`);
    if (module.version !== entry.version) {
      throw new Error(`Version ${module.versionLabel} gilt nicht für Informatiker/in EFZ 2021; dort gilt Version ${entry.version}.`);
    }
    saveModule(db, module, { sourceFile: name, sourceSha256: createHash('sha256').update(bytes).digest('hex') });
    const knowledge = module.objectives.reduce((sum, objective) => sum + objective.knowledge.length, 0);
    console.log(`✓ M${module.number} V${module.versionLabel}: ${module.objectives.length} Handlungsziele, ${knowledge} Kenntnisse`
      + (module.warnings.length ? `, ${module.warnings.length} Warnungen:\n    ${module.warnings.join('\n    ')}` : ''));
  } catch (error) {
    failed++;
    console.error(`✗ ${name}: ${error instanceof Error ? error.message : error}`);
  }
}
db.close();
process.exitCode = failed > 0 ? 1 : 0;
