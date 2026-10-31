// Sichert Datenbank und Arbeitsblätter in einen neuen Ordner (auch während StudyMate läuft).
// Die Sicherung enthält Personendaten: nur für dich lesbar ablegen, verschlüsselt ausser Haus
// bringen (Betrieb), alte Sicherungen nach der Löschfrist entfernen.
//
// Aufruf: npm run backup -- <zielordner>
import fs from 'node:fs';
import path from 'node:path';
import { createBackup } from '../server/backup.js';
import { readConfig } from '../server/config.js';
import { openDatabase } from '../server/db.js';

const target = process.argv[2];
if (!target) {
  console.error('Aufruf: npm run backup -- <zielordner>');
  process.exit(2);
}
const config = readConfig(process.env);
// Eine fehlende Datenbank (vertippter Pfad) wird nicht still neu angelegt und leer gesichert
if (!fs.existsSync(config.dbFile)) {
  console.error(`✗ Keine Datenbank unter ${config.dbFile}. Pfad prüfen (STUDYMATE_DB).`);
  process.exit(1);
}
// Nur lesen: keine Migration, die Sicherung zeigt den Stand, wie er ist
const db = openDatabase(config.dbFile);
try {
  const { dir, manifest } = await createBackup({ db, uploadsDir: config.uploadsDir, targetDir: path.resolve(target) });
  console.log(`✓ Sicherung in ${dir}: ${manifest.users} Personen, ${manifest.sheets} Arbeitsblätter, ${manifest.files} Dateien (Schema ${manifest.schemaVersion}).`);
} catch (error) {
  console.error(`✗ Sicherung gescheitert: ${error instanceof Error ? error.message : error}`);
  process.exitCode = 1;
} finally {
  db.close();
}
