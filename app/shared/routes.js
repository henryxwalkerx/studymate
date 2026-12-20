// Seiten der App. Der Server liefert für diese Pfade die App mit Status 200,
// für alle anderen Pfade ohne Dateiendung die App mit Status 404 (echte 404, kein Soft-404).
// Der Router im Browser nutzt dieselbe Tabelle.

/** @typedef {'home' | 'login' | 'loginConfirm' | 'loginForgot' | 'loginReset' | 'module' | 'practice' | 'written' | 'terms' | 'progress' | 'sheets' | 'privacy'} RouteName */
/** @typedef {{ name: RouteName, params: Record<string, string> }} RouteMatch */

/** @type {Array<{ name: RouteName, pattern: RegExp }>} */
const ROUTES = [
  { name: 'home', pattern: /^\/$/ },
  { name: 'privacy', pattern: /^\/privacy$/ },
  { name: 'login', pattern: /^\/login$/ },
  // Ziel des Anmeldelinks; das Token steht im Fragment (#token=…) und erreicht den Server nie
  { name: 'loginConfirm', pattern: /^\/login\/confirm$/ },
  // Passwort vergessen: Link anfordern, dann Ziel des Links (Token wieder nur im Fragment)
  { name: 'loginForgot', pattern: /^\/login\/forgot$/ },
  { name: 'loginReset', pattern: /^\/login\/reset$/ },
  // Modul-Dashboard; nur die kanonische Nummer (/module/123, nicht /module/M123 oder /module/0123)
  { name: 'module', pattern: /^\/module\/(?<id>[1-9]\d{2})$/ },
  // Üben; optional nur ein Handlungsziel über ?objective=2
  { name: 'practice', pattern: /^\/module\/(?<id>[1-9]\d{2})\/practice$/ },
  // Schriftliche Aufgaben mit Musterlösung; wichtigste Begriffe und Abkürzungen
  { name: 'written', pattern: /^\/module\/(?<id>[1-9]\d{2})\/written$/ },
  { name: 'terms', pattern: /^\/module\/(?<id>[1-9]\d{2})\/terms$/ },
  // Fortschritt in einem Modul
  { name: 'progress', pattern: /^\/module\/(?<id>[1-9]\d{2})\/progress$/ },
  // Arbeitsblätter eines Moduls («Scan a worksheet», «My sheets»)
  { name: 'sheets', pattern: /^\/module\/(?<id>[1-9]\d{2})\/files$/ },
];

/**
 * @param {string} pathname
 * @returns {RouteMatch | null}
 */
export function matchRoute(pathname) {
  for (const route of ROUTES) {
    const match = route.pattern.exec(pathname);
    if (match) return { name: route.name, params: { ...match.groups } };
  }
  return null;
}
