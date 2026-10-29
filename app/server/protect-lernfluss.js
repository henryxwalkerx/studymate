// Schutz der echten Lernfluss-Daten: Keine StudyMate-Datei und kein Werkzeug darf im
// Datenordner von Lernfluss liegen oder auf die Lerndatei zeigen. macOS unterscheidet
// Gross-/Kleinschreibung nicht, faltet Unicode und folgt Symlinks; deshalb löst der Schutz
// den Pfad zuerst über realpath auf und vergleicht zusätzlich Gerät und Inode.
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
 * Löst einen Pfad so weit wie möglich über realpath auf: den längsten existierenden Vorfahren
 * (Symlinks und Schreibweise wie im Dateisystem), dahinter den noch nicht existierenden Rest.
 * @param {string} file
 */
export function resolveReal(file) {
  const target = path.resolve(file);
  /** @type {string[]} */
  const rest = [];
  for (let current = target; ; current = path.dirname(current)) {
    try {
      return path.join(fs.realpathSync.native(current), ...rest.reverse());
    } catch {
      if (path.dirname(current) === current) return target;
      rest.push(path.basename(current));
    }
  }
}

/**
 * @param {string} candidate
 * @param {string} directory
 */
function textuallyInside(candidate, directory) {
  const relative = path.relative(directory.toLowerCase(), candidate.toLowerCase());
  return relative === '' || (relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative));
}

/**
 * true, wenn der Pfad im Datenordner von Lernfluss liegt oder auf die echte Lerndatei zeigt.
 * @param {string} file
 */
export function isInRealData(file) {
  const target = path.resolve(file);
  const resolved = resolveReal(target);
  const realDataDir = resolveReal(REAL_DATA_DIR);
  if (textuallyInside(target, REAL_DATA_DIR) || textuallyInside(resolved, realDataDir)) return true;

  // Gerät und Inode: erkennt Hardlinks und Unicode-Varianten, die realpath nicht vereinheitlicht
  const dataDir = statOrNull(REAL_DATA_DIR);
  if (sameNode(statOrNull(resolved), statOrNull(REAL_DATA_FILE))) return true;
  for (let current = resolved; ; current = path.dirname(current)) {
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
