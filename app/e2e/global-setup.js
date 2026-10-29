// Vor jedem Lauf der Browser-Prüfung: alte Bilder löschen, damit nur aktuelle übrig bleiben.
import fs from 'node:fs';
import { SCREENS_DIR } from './layout-checks.js';

export default function globalSetup() {
  fs.rmSync(SCREENS_DIR, { recursive: true, force: true });
}
