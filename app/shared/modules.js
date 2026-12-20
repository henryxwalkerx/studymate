// Modulnummern: Eingabe prüfen und einheitlich darstellen. Läuft im Browser und auf dem Server.
// In der URL steht nur die Zahl (/module/123), angezeigt wird «M123».

/** @typedef {'overview' | 'practice' | 'written' | 'terms' | 'files' | 'progress'} ModuleSection */

/**
 * Liest «M123», «m 123», «123» oder « 0123 » und gibt «123» zurück, sonst null.
 * Gültig sind genau drei Ziffern von 100 bis 999 (alle Modulnummern im Modulbaukasten
 * sind heute dreistellig). Ob es das Modul gibt, prüft erst das Nachschlagen.
 * @param {string} input
 * @returns {string | null}
 */
export function parseModuleInput(input) {
  const match = /^\s*m?\s*0*(\d+)\s*$/i.exec(input);
  if (!match) return null;
  const digits = match[1];
  return /^[1-9]\d{2}$/.test(digits) ? digits : null;
}

/**
 * «123» → «M123»
 * @param {string} id
 */
export function moduleLabel(id) {
  return `M${id}`;
}

/**
 * Pfad zu einem Bereich eines Moduls.
 * @param {string} id
 * @param {ModuleSection} [section]
 */
export function modulePath(id, section = 'overview') {
  return section === 'overview' ? `/module/${id}` : `/module/${id}/${section}`;
}
