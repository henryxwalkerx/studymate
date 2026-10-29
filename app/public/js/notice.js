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
 * Merkt eine Meldung für die Seite nach einem vollen Neuladen (z. B. nach dem Abmelden).
 * Ohne sessionStorage (privates Fenster, gesperrt) entfällt die Meldung; sonst ändert sich nichts.
 * @param {string} text
 */
export function flashNotice(text) {
  try {
    sessionStorage.setItem(FLASH_KEY, text);
  } catch {
    // Meldung entfällt
  }
}

/** Beim Start: gemerkte Meldung einmal zeigen. */
export function showFlashedNotice() {
  let text = null;
  try {
    text = sessionStorage.getItem(FLASH_KEY);
    sessionStorage.removeItem(FLASH_KEY);
  } catch {
    // nichts gemerkt
  }
  if (text) showNotice(text);
}
