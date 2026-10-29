// Schutz der echten Lernfluss-Daten: Keine StudyMate-Datei und kein Werkzeug darf im
// Datenordner von Lernfluss liegen oder auf die Lerndatei zeigen. macOS unterscheidet
// Gross-/Kleinschreibung nicht, faltet Unicode und folgt Symlinks; deshalb vergleicht der
// Schutz zusätzlich zum Pfadtext die Ordner und Dateien über Gerät und Inode.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const APP_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const LERNFLUSS_DIR = path.resolve(APP_DIR, '..');
export const REAL_DATA_DIR = path.join(LERNFLUSS_DIR, 'data');
export const REAL_DATA_FILE = path.join(REAL_DATA_DIR, 'sets.json');

/**
 * @param {string} file
 * @returns {fs.Stats | null}
 */
function statOrNull(file) {
  try {
    return fs.statSync(file);
  } catch {
    return null;
  }
}

/**
 * @param {fs.Stats | null} a
 * @param {fs.Stats | null} b
 */
function sameNode(a, b) {
  return Boolean(a && b && a.dev === b.dev && a.ino === b.ino);
}

/**
 * true, wenn der Pfad im Datenordner von Lernfluss liegt oder auf die echte Lerndatei zeigt.
 * @param {string} file
 */
export function isInRealData(file) {
  const target = path.resolve(file);
  // Pfadtext, ohne Rücksicht auf Gross-/Kleinschreibung
  const relative = path.relative(REAL_DATA_DIR.toLowerCase(), target.toLowerCase());
  const textuallyInside = relative === ''
    || (relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative));
  if (textuallyInside) return true;

  // Gerät und Inode: erkennt Symlinks, Hardlinks, andere Schreibweisen und Unicode-Varianten
  const dataDir = statOrNull(REAL_DATA_DIR);
  if (sameNode(statOrNull(target), statOrNull(REAL_DATA_FILE))) return true;
  for (let current = target; ; current = path.dirname(current)) {
    if (sameNode(statOrNull(current), dataDir)) return true;
    if (path.dirname(current) === current) return false;
  }
}

/**
 * Bricht ab, wenn ein Pfad im Datenordner von Lernfluss liegt oder auf die Lerndatei zeigt.
 * @param {string} file
 */
export function assertOutsideRealData(file) {
  if (isInRealData(file)) {
    throw new Error(`Abbruch: ${file} liegt im Ordner der echten Lerndaten (${REAL_DATA_DIR}) oder zeigt darauf.`);
  }
}
