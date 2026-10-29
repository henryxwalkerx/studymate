// Baut den lokalen Modulkatalog für den Pilot (Informatiker/in EFZ 2021, GBC Chur) aus den
// gespeicherten Übersichten des Modulbaukastens (Phase 1, in ../local/mbk/uebersichten/).
// Der Katalog enthält Modultitel, also Inhalte des Modulbaukastens: Er bleibt bis zur
// schriftlichen Zustimmung von ICT-Berufsbildung in ../local/ und kommt nie ins Repository.
//
// Aufruf: node tools/build-catalog.js
import fs from 'node:fs';
import path from 'node:path';
import { LERNFLUSS_DIR } from './lernfluss-paths.js';

const LOCAL_MBK = path.join(LERNFLUSS_DIR, 'local', 'mbk');
const OUTPUT = path.join(LOCAL_MBK, 'katalog-inf-2021.json');
const OVERVIEWS = { PE: 'ovPE.json', AE: 'ovAE.json' };

// Modulverteilung der GBC Chur (interner Schullehrplan vom 21.07.2024); in Klammern stand üK
/** @type {Record<'PE' | 'AE', Record<number, { school: string[], uek: string[] }>>} */
const GBC_PLAN = {
  PE: {
    1: { school: ['117', '431', '319', '162'], uek: ['187'] },
    2: { school: ['164', '231', '122', '114'], uek: ['106', '216'] },
    3: { school: ['123', '129', '346', '141'], uek: ['188'] },
    4: { school: ['143', '169', '158', '254'], uek: ['184'] },
    5: { school: ['159', '145'], uek: ['185'] },
    6: { school: ['300', '306'], uek: ['190'] },
    7: { school: ['157', '182'], uek: [] },
    8: { school: ['241', '245'], uek: [] },
  },
  AE: {
    1: { school: ['117', '431', '319', '162'], uek: ['187'] },
    2: { school: ['164', '231', '122', '114'], uek: ['106', '216'] },
    3: { school: ['293', '320', '346', '322'], uek: ['294'] },
    4: { school: ['165', '347', '426', '254'], uek: ['295'] },
    5: { school: ['323', '450'], uek: ['335'] },
    6: { school: ['183', '306'], uek: ['259'] },
    7: { school: ['321', '324'], uek: [] },
    8: { school: ['241', '245'], uek: [] },
  },
};

/**
 * Liest eine Übersicht: Nummer, Pflicht/Wahlpflicht, Lehrjahr, Version und Titel.
 * @param {string} text gerenderter Text der Übersichtsseite
 */
function parseOverview(text) {
  const lines = text.split('\n').map((line) => line.trim());
  /** @type {Array<{ number: string, kind: string, year: number | null, version: number, title: string }>} */
  const modules = [];
  /** @type {number | null} */
  let year = null;
  for (let i = 0; i < lines.length; i++) {
    const yearMatch = /^(\d)\. Lehrjahr$/.exec(lines[i]);
    if (yearMatch) {
      year = Number(yearMatch[1]);
      continue;
    }
    if (!/^\d{3}$/.test(lines[i]) || !['pfl', 'wpfl'].includes(lines[i + 1])) continue;
    let j = i + 2;
    while (j < lines.length && !/^V\d+$/.test(lines[j])) j++;
    if (j >= lines.length) break;
    modules.push({ number: lines[i], kind: lines[i + 1], year, version: Number(lines[j].slice(1)), title: lines[j + 1] });
    i = j + 1;
  }
  return modules;
}

/** @type {Map<string, { number: string, version: number, title: string, tracks: Record<string, { kind: string, year: number | null, semester: number | null, place: string | null }> }>} */
const catalog = new Map();
for (const [track, file] of Object.entries(OVERVIEWS)) {
  const source = JSON.parse(fs.readFileSync(path.join(LOCAL_MBK, 'uebersichten', file), 'utf8'));
  for (const module of parseOverview(source.text)) {
    const entry = catalog.get(module.number) ?? { number: module.number, version: module.version, title: module.title, tracks: {} };
    if (entry.version !== module.version) {
      throw new Error(`M${module.number}: unterschiedliche Versionen in PE und AE (${entry.version}/${module.version})`);
    }
    const plan = Object.entries(GBC_PLAN[/** @type {'PE' | 'AE'} */ (track)]);
    const inPlan = plan.find(([, semester]) => semester.school.includes(module.number) || semester.uek.includes(module.number));
    entry.tracks[track] = {
      kind: module.kind,
      year: module.year,
      semester: inPlan ? Number(inPlan[0]) : null,
      place: inPlan ? (inPlan[1].uek.includes(module.number) ? 'uek' : 'school') : null,
    };
    catalog.set(module.number, entry);
  }
}

const modules = [...catalog.values()].sort((a, b) => a.number.localeCompare(b.number))
  .map((entry) => ({ ...entry, pilot: Object.values(entry.tracks).some((track) => track.semester !== null) }));
const result = {
  description: 'Modulkatalog Informatiker/in EFZ 2021 (PE und AE) mit GBC-Pilot. Inhalte des Modulbaukastens: nur lokal.',
  source: 'Übersichten www.modulbaukasten.ch (PE 1eac87d6-6d82-eb11-a812-0022486f6f83, AE 13d8d40b-6d82-eb11-a812-0022486f6f83), abgerufen 28.10.2026; GBC-Schullehrplan vom 21.07.2024',
  modules,
};
fs.writeFileSync(OUTPUT, `${JSON.stringify(result, null, 2)}\n`);
console.log(`Katalog geschrieben: ${modules.length} Module, davon ${modules.filter((m) => m.pilot).length} im GBC-Pilot → ${OUTPUT}`);
