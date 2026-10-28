// Pfade zum eingefrorenen Lernfluss und Schutz der echten Lerndaten.
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const APP_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const LERNFLUSS_DIR = path.resolve(APP_DIR, '..');
export const REAL_DATA_DIR = path.join(LERNFLUSS_DIR, 'data');
export const REAL_DATA_FILE = path.join(REAL_DATA_DIR, 'sets.json');

/**
 * Bricht ab, wenn ein Datenpfad im Ordner der echten Lerndaten liegt.
 * Werkzeuge dürfen Lernfluss nur mit synthetischen Daten starten.
 * @param {string} file
 */
export function assertOutsideRealData(file) {
  const relative = path.relative(REAL_DATA_DIR, path.resolve(file));
  const inside = relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative));
  if (inside) {
    throw new Error(`Abbruch: ${file} liegt im Ordner der echten Lerndaten (${REAL_DATA_DIR}).`);
  }
}
