// Gäste (Plugin anonymous von Better Auth): Übernahme ihrer Daten beim Login im selben
// Browser, Aufräumen verwaister Gäste nach 30 Tagen und abgelaufener Anmeldelinks.
import { scrubDeleted } from './db.js';

/**
 * Übernahme beim Login, pro Tabelle mit Spalte user_id: ein SQL, das die Zeilen des Gasts
 * (zweiter Parameter) mit denen des Kontos (erster Parameter) zusammenführt. Was das Konto schon
 * hat, bleibt; leere Felder füllt der Gast. Danach löscht moveGuestData die Gastzeilen.
 * Neue Tabellen mit user_id müssen hier stehen (ein Test prüft das).
 * @type {Record<string, string>}
 */
export const GUEST_DATA_MERGES = {
  // Gleiches Modul in beiden: das spätere Prüfungsdatum gilt (ein vergangenes Datum des Kontos
  // verdrängt nicht das eben als Gast gesetzte); zuletzt geöffnet = später
  user_module: `
    INSERT INTO user_module (user_id, module_number, exam_date, last_opened_at)
    SELECT ?, module_number, exam_date, last_opened_at FROM user_module WHERE user_id = ?
    ON CONFLICT (user_id, module_number) DO UPDATE SET
      exam_date = CASE
        WHEN user_module.exam_date IS NULL THEN excluded.exam_date
        WHEN excluded.exam_date IS NULL THEN user_module.exam_date
        ELSE max(user_module.exam_date, excluded.exam_date) END,
      last_opened_at = max(user_module.last_opened_at, excluded.last_opened_at)`,
  // Runden und Antworten gehören ab jetzt dem Konto (IDs bleiben, nichts kollidiert)
  practice_round: 'UPDATE practice_round SET user_id = ? WHERE user_id = ?',
  // Gleiche Browser-Kennung bei Konto und Gast (praktisch ausgeschlossen): Kennung des Gasts
  // eindeutig machen, statt die Antwort zu verlieren (sonst fehlte in der Runde eine Position)
  answer: `
    UPDATE answer SET
      client_id = CASE
        WHEN EXISTS (SELECT 1 FROM answer AS other WHERE other.user_id = ?1 AND other.client_id = answer.client_id)
        THEN answer.client_id || ':g' || answer.id ELSE answer.client_id END,
      user_id = ?1
    WHERE user_id = ?2`,
  // Gleiche Frage in beiden: die höhere Stufe gilt (gezeigtes Wissen), Fehler zählen zusammen
  question_state: `
    INSERT INTO question_state (user_id, question_id, stage, familiar_round, misses, updated_at)
    SELECT ?, question_id, stage, familiar_round, misses, updated_at FROM question_state WHERE user_id = ?
    ON CONFLICT (user_id, question_id) DO UPDATE SET
      stage = max(question_state.stage, excluded.stage),
      familiar_round = CASE WHEN excluded.stage > question_state.stage THEN excluded.familiar_round ELSE question_state.familiar_round END,
      misses = question_state.misses + excluded.misses,
      updated_at = max(question_state.updated_at, excluded.updated_at)`,
  // Gäste laden keine Arbeitsblätter hoch (F8, die API lehnt das ab): nichts zu übernehmen. Gäbe
  // es doch Zeilen, lägen ihre Dateien im Ordner des Gasts; umhängen ginge dann nicht.
  sheet: 'SELECT ?1, ?2 WHERE 0',
  // Meldungen zu Fragen: Hat das Konto dieselbe Frage schon gemeldet, bleibt seine Meldung
  report: `
    INSERT INTO report (user_id, question_id, reason, created_at, resolved_at)
    SELECT ?1, question_id, reason, created_at, resolved_at FROM report WHERE user_id = ?2
    ON CONFLICT (user_id, question_id) DO NOTHING`,
};

export const GUEST_RETENTION_DAYS = 30;

/**
 * Hängt die Daten eines Gasts an ein Konto um. Wirft nie: Ein Fehler hier würde sonst den
 * Login abbrechen, nachdem das Token schon verbraucht ist (siehe Abklärung zu Better Auth).
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {string} guestId
 * @param {string} userId
 * @param {Record<string, string>} [merges]
 * @returns {boolean} ob die Übernahme geklappt hat
 */
export function moveGuestData(db, guestId, userId, merges = GUEST_DATA_MERGES) {
  try {
    db.exec('SAVEPOINT move_guest');
    try {
      for (const [table, merge] of Object.entries(merges)) {
        db.prepare(merge).run(userId, guestId);
        db.prepare(`DELETE FROM "${table}" WHERE user_id = ?`).run(guestId);
      }
      db.exec('RELEASE move_guest');
      return true;
    } catch (error) {
      db.exec('ROLLBACK TO move_guest');
      db.exec('RELEASE move_guest');
      console.error('Gast-Daten wurden nicht übernommen:', error instanceof Error ? error.message : error);
      return false;
    }
  } catch (error) {
    console.error('Gast-Daten wurden nicht übernommen:', error instanceof Error ? error.message : error);
    return false;
  }
}

/**
 * Löscht Gäste, die älter als 30 Tage sind und keine gültige Session mehr haben.
 * Sessions, Konten und (über Fremdschlüssel) ihre Daten verschwinden mit.
 * Better Auth speichert Zeitpunkte als ISO-Text; der Vergleich als Text ist deshalb korrekt.
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {Date} [now]
 * @returns {number} Anzahl gelöschter Gäste
 */
export function cleanupGuests(db, now = new Date()) {
  const cutoff = new Date(now.getTime() - GUEST_RETENTION_DAYS * 24 * 60 * 60_000).toISOString();
  const result = db.prepare(`
    DELETE FROM "user"
    WHERE "isAnonymous" = 1
      AND "createdAt" < ?
      AND NOT EXISTS (SELECT 1 FROM "session" s WHERE s."userId" = "user"."id" AND s."expiresAt" > ?)
  `).run(cutoff, now.toISOString());
  if (Number(result.changes) > 0) scrubDeleted(db);
  return Number(result.changes);
}

/** Abgeschlossene Jobs (fertig oder gescheitert) bleiben so lange als Verlauf */
export const JOB_RETENTION_DAYS = 30;

/**
 * Entfernt alte, abgeschlossene Jobs (das Kostenprotokoll in generation bleibt, ohne Job-Bezug).
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {Date} [now]
 */
export function cleanupJobs(db, now = new Date()) {
  const cutoff = new Date(now.getTime() - JOB_RETENTION_DAYS * 24 * 60 * 60_000).toISOString();
  return Number(db.prepare("DELETE FROM job WHERE status IN ('done', 'failed') AND updated_at < ?").run(cutoff).changes);
}

/**
 * Löscht abgelaufene Anmeldelinks. Better Auth entfernt einen Link erst beim Einlösen; ein nie
 * benutzter Link bliebe sonst samt Adresse in der Datenbank.
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {Date} [now]
 * @returns {number} Anzahl gelöschter Links
 */
export function cleanupExpiredLinks(db, now = new Date()) {
  const result = db.prepare('DELETE FROM "verification" WHERE "expiresAt" < ?').run(now.toISOString());
  return Number(result.changes);
}
