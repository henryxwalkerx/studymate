// Stellt eine Sicherung wieder her. StudyMate muss gestoppt sein (der Befehl prüft, ob der Port
// belegt ist). Die bisherige Datenbank und Ablage bleiben im Ordner «before-restore-<Zeit>» liegen.
//
// Aufruf: npm run restore -- <sicherungsordner> --yes
import net from 'node:net';
import path from 'node:path';
import { restoreBackup } from '../server/backup.js';
import { readConfig } from '../server/config.js';
import { MIGRATIONS } from '../server/migrations.js';

const args = process.argv.slice(2);
const source = args.find((arg) => !arg.startsWith('--'));
if (!source || !args.includes('--yes')) {
  console.error('Aufruf: npm run restore -- <sicherungsordner> --yes');
  console.error('Ersetzt die Datenbank und die Arbeitsblätter durch die Sicherung (die bisherigen bleiben daneben liegen).');
  process.exit(2);
}
const config = readConfig(process.env);

/** Läuft StudyMate noch? (Port belegt) */
const portInUse = () => new Promise((resolve) => {
  const socket = net.connect({ host: config.host === '::1' ? '::1' : '127.0.0.1', port: config.port });
  socket.once('connect', () => {
    socket.destroy();
    resolve(true);
  });
  socket.once('error', () => resolve(false));
});
if (await portInUse()) {
  console.error(`✗ Auf Port ${config.port} läuft noch etwas (StudyMate?). Erst beenden, dann wiederherstellen.`);
  process.exit(1);
}
try {
  const { kept, manifest } = restoreBackup({
    backupDir: path.resolve(source), dbFile: config.dbFile, uploadsDir: config.uploadsDir,
    maxSchemaVersion: Math.max(...MIGRATIONS.map((migration) => migration.version)),
  });
  console.log(`✓ Wiederhergestellt: Sicherung vom ${manifest.createdAt} (${manifest.users} Personen, ${manifest.sheets} Arbeitsblätter).`);
  for (const file of kept) console.log(`  Bisherige Daten beiseitegelegt: ${file}`);
} catch (error) {
  console.error(`✗ Wiederherstellung gescheitert: ${error instanceof Error ? error.message : error}`);
  process.exitCode = 1;
}
