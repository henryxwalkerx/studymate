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
import { scrubDeleted } from '../db.js';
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
 * @property {string | null} error Grund, wenn das Lesen gescheitert ist
 * @property {number[] | null} matchedObjectives passende Handlungsziele (nach dem Zuordnen)
 * @property {number | null} questionCount geschriebene Fragen
 * @property {boolean} originalDeleted Original nach dem Lesen gelöscht (kein Download mehr)
 * @property {{ status: string, error: string | null, nextAttemptAt: string | null } | null} job
 *   Verarbeitung: neuester Job (wartet, läuft, fertig …) oder null, wenn es keinen gibt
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
  error: row.error ?? null,
  matchedObjectives: row.matched_objectives ? JSON.parse(String(row.matched_objectives)) : null,
  questionCount: row.question_count === null || row.question_count === undefined ? null : Number(row.question_count),
  originalDeleted: row.original_deleted === 1,
  job: row.job_status ? { status: String(row.job_status), error: row.job_error ?? null, nextAttemptAt: row.job_next ?? null } : null,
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
    SELECT s.*, j.status AS job_status, j.error AS job_error, j.next_attempt_at AS job_next FROM sheet s
    LEFT JOIN job j ON j.id = (SELECT max(id) FROM job WHERE kind = 'sheet' AND target_key = 'sheet:' || s.id)
    WHERE s.user_id = ? AND s.module_number = ?
    ORDER BY s.created_at DESC, s.rowid DESC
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
 * Löscht Datei, Eintrag, gelesenen Text und die Fragen des Blatts. false, wenn es das Blatt (für
 * diese Person) nicht gibt. Zuerst die Datei: Scheitert das, bleibt alles, wie es war.
 * @param {DatabaseSync} db
 * @param {string} uploadsDir
 * @param {string} userId
 * @param {string} id
 * @param {Date} [now]
 */
export function deleteSheet(db, uploadsDir, userId, id, now = new Date()) {
  const sheet = getSheet(db, uploadsDir, userId, id);
  if (!sheet) return false;
  fs.rmSync(sheet.file, { force: true });
  const stamp = now.toISOString();
  db.exec('BEGIN');
  try {
    // Fragen aus dem Blatt: Inhalt leeren und zurückziehen. Die Zeilen bleiben, damit Antworten und
    // Fortschritt stimmen; offene Runden verlieren die noch unbeantworteten Einträge
    const questionIds = db.prepare('SELECT id FROM question WHERE sheet_id = ? AND owner_user_id = ?').all(id, userId).map((row) => Number(row.id));
    const ids = JSON.stringify(questionIds);
    db.prepare(`
      UPDATE question SET prompt = '', options = '[]', explanation = '', hint = NULL, retired_at = coalesce(retired_at, ?),
        source_key = source_key || '#deleted' || id, sheet_id = NULL, updated_at = ?
      WHERE id IN (SELECT value FROM json_each(?))
    `).run(stamp, stamp, ids);
    // Nur offene Runden (nicht beendet, nicht abgebrochen) verlieren ihre unbeantworteten Einträge
    const rounds = db.prepare(`
      SELECT DISTINCT ri.round_id FROM round_item ri JOIN practice_round r ON r.id = ri.round_id
      WHERE r.finished_at IS NULL AND r.abandoned_at IS NULL AND ri.question_id IN (SELECT value FROM json_each(?))
    `).all(ids).map((row) => String(row.round_id));
    const removable = `
      FROM round_item WHERE question_id IN (SELECT value FROM json_each(?))
        AND round_id IN (SELECT value FROM json_each(?))
        AND NOT EXISTS (SELECT 1 FROM answer a WHERE a.round_id = round_item.round_id AND a.position = round_item.position)`;
    db.prepare(`INSERT OR IGNORE INTO round_item_removed (round_id, position) SELECT round_id, position ${removable}`)
      .run(ids, JSON.stringify(rounds));
    db.prepare(`DELETE ${removable}`).run(ids, JSON.stringify(rounds));
    // Runden ohne offene Einträge: mit Antworten beendet, ohne Antworten gelöscht (wie beim Abbrechen)
    for (const roundId of rounds) {
      const open = db.prepare(`
        SELECT 1 FROM round_item ri WHERE ri.round_id = ?
          AND NOT EXISTS (SELECT 1 FROM answer a WHERE a.round_id = ri.round_id AND a.position = ri.position)
      `).get(roundId);
      if (open) continue;
      const answered = db.prepare('SELECT 1 FROM answer WHERE round_id = ?').get(roundId);
      if (answered) db.prepare('UPDATE practice_round SET finished_at = ? WHERE id = ?').run(stamp, roundId);
      else db.prepare('DELETE FROM practice_round WHERE id = ?').run(roundId);
    }
    // Wartende Verarbeitung abbrechen; der gelesene Text verschwindet mit dem Blatt (CASCADE)
    db.prepare("UPDATE job SET status = 'failed', error = 'deleted', updated_at = ? WHERE kind = 'sheet' AND target_key = ? AND status = 'queued'")
      .run(stamp, `sheet:${id}`);
    db.prepare('DELETE FROM sheet WHERE id = ? AND user_id = ?').run(id, userId);
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
  scrubDeleted(db);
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
    return {
      id, name, kind, size, status: 'received', version, createdAt,
      error: null, matchedObjectives: null, questionCount: null, originalDeleted: false, job: null,
    };
  } finally {
    if (!kept) fs.rmSync(file, { force: true });
  }
}
