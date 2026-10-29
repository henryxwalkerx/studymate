// Gäste (Plugin anonymous von Better Auth): Übernahme ihrer Daten beim Login im selben
// Browser, Aufräumen verwaister Gäste nach 30 Tagen und abgelaufener Anmeldelinks.

/**
 * Übernahme beim Login, pro Tabelle mit Spalte user_id: ein SQL, das die Zeilen des Gasts
 * (zweiter Parameter) mit denen des Kontos (erster Parameter) zusammenführt. Was das Konto schon
 * hat, bleibt; leere Felder füllt der Gast. Danach löscht moveGuestData die Gastzeilen.
 * Mit dem Üben kommen weitere Tabellen dazu.
 * @type {Record<string, string>}
 */
export const GUEST_DATA_MERGES = {
  // Gleiches Modul in beiden: Prüfungsdatum des Kontos bleibt, sonst das des Gasts; zuletzt geöffnet = später
  user_module: `
    INSERT INTO user_module (user_id, module_number, exam_date, last_opened_at)
    SELECT ?, module_number, exam_date, last_opened_at FROM user_module WHERE user_id = ?
    ON CONFLICT (user_id, module_number) DO UPDATE SET
      exam_date = COALESCE(user_module.exam_date, excluded.exam_date),
      last_opened_at = max(user_module.last_opened_at, excluded.last_opened_at)`,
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
  return Number(result.changes);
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
