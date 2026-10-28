// Synthetische Testdaten im Lernfluss-Format (version 1). Feste IDs, damit Tests
// direkt auf ein Set navigieren können. Nie mit echten Daten mischen.

/** @typedef {{ id: string, term: string, definition: string }} LernflussCard */
/**
 * @typedef {object} LernflussSet
 * @property {string} id
 * @property {string} title
 * @property {string} description
 * @property {LernflussCard[]} cards
 * @property {Record<string, number>} progress
 * @property {Record<string, unknown>} settings
 * @property {number | null} lastStudied
 * @property {number} createdAt
 * @property {number} updatedAt
 */
/** @typedef {{ version: 1, sets: LernflussSet[] }} LernflussData */

export const NET_SET_ID = '00000000-0000-4000-8000-000000000001';
export const OSI_SET_ID = '00000000-0000-4000-8000-000000000002';

/**
 * @param {number} setNumber
 * @param {Array<[string, string]>} pairs
 * @returns {LernflussCard[]}
 */
function makeCards(setNumber, pairs) {
  return pairs.map(([term, definition], index) => ({
    id: `00000000-0000-4000-8000-${String(setNumber * 1000 + index + 1).padStart(12, '0')}`,
    term,
    definition,
  }));
}

/** @returns {LernflussData} */
export function makeLernflussTestData() {
  const t0 = Date.parse('2026-10-20T08:00:00Z');
  const netCards = makeCards(1, [
    ['Router', 'Verbindet verschiedene Netzwerke und leitet Pakete anhand der IP-Adresse weiter'],
    ['Switch', 'Verbindet Geräte im selben Netzwerk anhand der MAC-Adresse'],
    ['DHCP', 'Vergibt IP-Adressen automatisch an Geräte im Netzwerk'],
    ['DNS', 'Übersetzt Domainnamen in IP-Adressen'],
    ['Subnetzmaske', 'Trennt Netz- und Hostanteil einer IP-Adresse'],
    ['Gateway', 'Übergang vom lokalen Netz in ein anderes Netz, z. B. ins Internet'],
  ]);
  const osiCards = makeCards(2, [
    ['OSI-Schicht 1', 'Bitübertragungsschicht'],
    ['OSI-Schicht 2', 'Sicherungsschicht'],
    ['OSI-Schicht 3', 'Vermittlungsschicht'],
    ['OSI-Schicht 4', 'Transportschicht'],
    ['OSI-Schicht 5', 'Sitzungsschicht'],
    ['OSI-Schicht 7', 'Anwendungsschicht'],
  ]);
  return {
    version: 1,
    sets: [
      {
        id: NET_SET_ID,
        title: 'Netzwerk-Grundlagen (Test)',
        description: 'Synthetische Testdaten: Netzwerkbegriffe',
        cards: netCards,
        progress: {},
        settings: {},
        lastStudied: null,
        createdAt: t0,
        updatedAt: t0,
      },
      {
        id: OSI_SET_ID,
        title: 'OSI-Modell (Test)',
        description: 'Synthetische Testdaten: alle Karten «Vertraut», damit Schreibfragen kommen',
        cards: osiCards,
        progress: Object.fromEntries(osiCards.map((card) => [card.id, 1])),
        settings: {},
        lastStudied: t0 + 3_600_000,
        createdAt: t0 + 60_000,
        updatedAt: t0 + 60_000,
      },
    ],
  };
}
