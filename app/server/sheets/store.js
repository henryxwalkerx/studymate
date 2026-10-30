// Arbeitsblätter: private Ablage pro Person und Einträge in der Tabelle sheet.
// Dateien liegen in <uploads>/<Person>/<zufällige ID> (Ordner 0700, Dateien 0600), nie unter
// public/: Es gibt sie nur über die angemeldete Route mit Besitzprüfung und nur als Download.
// Ein Upload wird beim Empfang gezählt (nie mehr als 20 MiB und nie mehr als angekündigt),
// gehasht und erst nach der Prüfung des Inhalts eingetragen; bei jedem Fehler fällt die Datei weg.
// Gäste laden nichts hoch (F8). Dateien ohne Eintrag (abgebrochener Upload beim Absturz, Eintrag
// über ON DELETE CASCADE mit dem Konto gelöscht) räumt sweepOrphanFiles beim Start weg.
import { createHash, randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { MAX_SHEET_BYTES } from '../../shared/sheets.js';
import { assertOutsideRealData } from '../protect-lernfluss.js';
import { detectSheetKind } from './detect.js';

/** @typedef {import('node:sqlite').DatabaseSync} DatabaseSync */
/** @typedef {import('../../shared/sheets.js').SheetKind} SheetKind */

export const SHEET_ID = /^[A-Za-z0-9_-]{22}$/;
/** Platz pro Person für alle Blätter zusammen */
export const MAX_BYTES_PER_USER = 300 * 1024 * 1024;
const USER_ID = /^[A-Za-z0-9_-]{1,64}$/;

/** @type {Record<SheetKind, string>} */
export const SHEET_MIME = {
  pdf: 'application/pdf',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  text: 'text/plain; charset=utf-8',
  image: 'image/jpeg',
};

export class SheetError extends Error {
  /**
   * @param {number} status
   * @param {string} code
   * @param {Record<string, unknown>} [details] zusätzliche Felder für die Antwort
   */
  constructor(status, code, details = {}) {
    super(code);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

/**
 * @typedef {object} SheetSummary
 * @property {string} id
 * @property {string} name
 * @property {SheetKind} kind
 * @property {number} size
 * @property {'received' | 'reading' | 'matching' | 'writing' | 'ready' | 'failed'} status
 * @property {number} version Modulversion, zu der das Blatt hochgeladen wurde
 * @property {string} createdAt
 */

/**
 * Ordner einer Person. Die ID kommt von Better Auth; was nicht wie eine ID aussieht, bricht ab,
 * statt einen Pfad daraus zu bauen.
 * @param {string} uploadsDir
 * @param {string} userId
 */
function userDir(uploadsDir, userId) {
  if (!USER_ID.test(userId)) throw new Error('Unerwartete Benutzer-ID für die Ablage');
  const dir = path.join(uploadsDir, userId);
  assertOutsideRealData(dir);
  return dir;
}

/**
 * @param {Record<string, any>} row
 * @returns {SheetSummary}
 */
const toSummary = (row) => ({
  id: String(row.id),
  name: String(row.file_name),
  kind: row.kind,
  size: Number(row.size),
  status: row.status,
  version: Number(row.module_version),
  createdAt: String(row.created_at),
});

/**
 * Belegter Platz einer Person in Byte.
 * @param {DatabaseSync} db
 * @param {string} userId
 */
export function usedBytes(db, userId) {
  return Number(db.prepare('SELECT coalesce(sum(size), 0) AS n FROM sheet WHERE user_id = ?').get(userId)?.n);
}

/**
 * Blätter einer Person zu einem Modul, neueste zuerst. Alle Versionen: Auch Blätter zu einer
 * älteren Fassung belegen Platz und müssen sich löschen lassen.
 * @param {DatabaseSync} db
 * @param {string} userId
 * @param {string} number
 * @returns {SheetSummary[]}
 */
export function listSheets(db, userId, number) {
  return db.prepare(`
    SELECT * FROM sheet WHERE user_id = ? AND module_number = ?
    ORDER BY created_at DESC, rowid DESC
  `).all(userId, number).map(toSummary);
}

/**
 * Ein Blatt der Person (fremde und unbekannte sehen gleich aus: null) mit Pfad der Datei.
 * @param {DatabaseSync} db
 * @param {string} uploadsDir
 * @param {string} userId
 * @param {string} id
 * @returns {(SheetSummary & { file: string }) | null}
 */
export function getSheet(db, uploadsDir, userId, id) {
  if (!SHEET_ID.test(id)) return null;
  const row = db.prepare('SELECT * FROM sheet WHERE id = ? AND user_id = ?').get(id, userId);
  return row ? { ...toSummary(row), file: path.join(userDir(uploadsDir, userId), id) } : null;
}

/**
 * Löscht Datei und Eintrag. false, wenn es das Blatt (für diese Person) nicht gibt. Zuerst die
 * Datei: Scheitert das, bleibt alles, wie es war; ein Eintrag ohne Datei kann nicht entstehen.
 * @param {DatabaseSync} db
 * @param {string} uploadsDir
 * @param {string} userId
 * @param {string} id
 */
export function deleteSheet(db, uploadsDir, userId, id) {
  const sheet = getSheet(db, uploadsDir, userId, id);
  if (!sheet) return false;
  fs.rmSync(sheet.file, { force: true });
  db.prepare('DELETE FROM sheet WHERE id = ? AND user_id = ?').run(id, userId);
  return true;
}

/**
 * Entfernt Dateien ohne Eintrag (Reste abgebrochener Uploads, Dateien gelöschter Konten) und
 * leere Ordner. Läuft beim Start, solange noch kein Upload unterwegs ist.
 * @param {DatabaseSync} db
 * @param {string} uploadsDir
 * @returns {number} entfernte Dateien
 */
export function sweepOrphanFiles(db, uploadsDir) {
  let entries;
  try {
    entries = fs.readdirSync(uploadsDir, { withFileTypes: true });
  } catch {
    return 0;
  }
  const known = db.prepare('SELECT 1 FROM sheet WHERE id = ? AND user_id = ?');
  let removed = 0;
  for (const entry of entries) {
    if (!entry.isDirectory() || !USER_ID.test(entry.name)) continue;
    const dir = userDir(uploadsDir, entry.name);
    for (const file of fs.readdirSync(dir)) {
      if (known.get(file, entry.name)) continue;
      fs.rmSync(path.join(dir, file), { force: true, recursive: true });
      removed++;
    }
    if (fs.readdirSync(dir).length === 0) fs.rmdirSync(dir);
  }
  return removed;
}

/**
 * Nimmt den Body einer Anfrage als Arbeitsblatt entgegen. Wirft SheetError mit HTTP-Status.
 * @param {DatabaseSync} db
 * @param {AsyncIterable<Buffer>} body
 * @param {object} options
 * @param {string} options.uploadsDir
 * @param {string} options.userId
 * @param {string} options.number Modulnummer
 * @param {number} options.version Modulversion
 * @param {string} options.name bereinigter Dateiname
 * @param {SheetKind} options.kind Art nach der Endung; der Inhalt muss dazu passen
 * @param {number} options.declaredSize Content-Length
 * @param {Date} [options.now]
 * @returns {Promise<SheetSummary>}
 */
export async function receiveSheet(db, body, { uploadsDir, userId, number, version, name, kind, declaredSize, now = new Date() }) {
  if (usedBytes(db, userId) + declaredSize > MAX_BYTES_PER_USER) throw new SheetError(409, 'storage_full');
  const dir = userDir(uploadsDir, userId);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const id = randomBytes(16).toString('base64url');
  const file = path.join(dir, id);
  const hash = createHash('sha256');
  let size = 0;
  let kept = false;
  const handle = await fs.promises.open(file, 'wx', 0o600);
  try {
    try {
      for await (const chunk of body) {
        size += chunk.length;
        // Nie mehr als erlaubt und nie mehr als angekündigt annehmen
        if (size > MAX_SHEET_BYTES || size > declaredSize) throw new SheetError(413, 'too_large');
        hash.update(chunk);
        await handle.write(chunk);
      }
    } finally {
      await handle.close();
    }
    if (size !== declaredSize) throw new SheetError(400, 'incomplete');
    if (detectSheetKind(file) !== kind) throw new SheetError(415, 'content_mismatch');
    const sha256 = hash.digest('hex');
    const same = db.prepare(`
      SELECT file_name FROM sheet WHERE user_id = ? AND module_number = ? AND module_version = ? AND sha256 = ?
    `).get(userId, number, version, sha256);
    if (same) throw new SheetError(409, 'duplicate', { name: String(same.file_name) });
    // Noch einmal nach dem Empfang: Zwei gleichzeitige Uploads dürfen den Platz nicht überziehen
    if (usedBytes(db, userId) + size > MAX_BYTES_PER_USER) throw new SheetError(409, 'storage_full');
    const createdAt = now.toISOString();
    db.prepare(`
      INSERT INTO sheet (id, user_id, module_number, module_version, file_name, kind, size, sha256, status, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'received', ?)
    `).run(id, userId, number, version, name, kind, size, sha256, createdAt);
    kept = true;
    return { id, name, kind, size, status: 'received', version, createdAt };
  } finally {
    if (!kept) fs.rmSync(file, { force: true });
  }
}
