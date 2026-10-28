// Seiten der App. Der Server liefert für diese Pfade die App mit Status 200,
// für alle anderen Pfade ohne Dateiendung die App mit Status 404 (echte 404, kein Soft-404).
// Der Router im Browser nutzt dieselbe Tabelle.

/** @typedef {'home' | 'login'} RouteName */
/** @typedef {{ name: RouteName, params: Record<string, string> }} RouteMatch */

/** @type {Array<{ name: RouteName, pattern: RegExp }>} */
const ROUTES = [
  { name: 'home', pattern: /^\/$/ },
  { name: 'login', pattern: /^\/login$/ },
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
