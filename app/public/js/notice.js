// Meldungen, die zu keiner einzelnen Seite gehören (angemeldet, abgemeldet, Änderung in einem
// anderen Tab, Abmelden fehlgeschlagen): sichtbar unter der Kopfzeile und für Screenreader
// angesagt. Der nächste Seitenwechsel räumt sie weg.
const FLASH_KEY = 'studymate-notice';

/** @type {ReturnType<typeof setTimeout> | undefined} */
let pending;

export function clearNotice() {
  clearTimeout(pending);
  for (const id of ['notice-status', 'notice-alert']) {
    const element = document.getElementById(id);
    if (element) element.textContent = '';
  }
}

/**
 * @param {string} text
 * @param {'info' | 'problem'} [kind] problem: sofort angesagt (role=alert)
 */
export function showNotice(text, kind = 'info') {
  clearNotice();
  const target = document.getElementById(kind === 'problem' ? 'notice-alert' : 'notice-status');
  if (!target) return;
  // Kurz warten: Eine Live-Region, die sich gleich nach dem Zeichnen ändert, sagen manche
  // Screenreader sonst nicht an
  pending = setTimeout(() => {
    target.textContent = text;
  }, 50);
}

/**
 * Merkt sich für die Seite nach einem vollen Neuladen (An- oder Abmelden), dass sie den
 * Anmeldestatus melden soll. Den Text bildet erst die neue Seite aus dem dann geladenen Status,
 * damit Meldung und Kopfzeile nie verschiedene Dinge sagen (z. B. wenn ein anderer Tab
 * inzwischen ab- oder angemeldet hat). Ohne sessionStorage entfällt die Meldung.
 */
export function flashSessionNotice(kind = /** @type {'session' | 'deleted'} */ ('session')) {
  try {
    sessionStorage.setItem(FLASH_KEY, kind);
  } catch {
    // Meldung entfällt
  }
}

/**
 * Beim Start: Soll der Anmeldestatus gemeldet werden? «deleted»: Das Konto wurde eben gelöscht.
 * (Nur einmal, danach null.)
 * @returns {'session' | 'deleted' | null}
 */
export function takeFlashedSessionNotice() {
  try {
    const flagged = sessionStorage.getItem(FLASH_KEY);
    sessionStorage.removeItem(FLASH_KEY);
    return flagged === 'session' || flagged === 'deleted' ? flagged : null;
  } catch {
    return null;
  }
}
