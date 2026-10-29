// Modulkatalog des Pilots (Informatiker/in EFZ 2021, GBC Chur): Nummer, gültige Version,
// Titel und ob die GBC das Modul unterrichtet. Er enthält Inhalte des Modulbaukastens und liegt
// deshalb bis zur schriftlichen Zustimmung von ICT-Berufsbildung nur in ../local/ (erzeugt mit
// tools/build-catalog.js). Ohne Katalog kennt StudyMate keine Module und sagt das.
import fs from 'node:fs';
import { z } from 'zod';

const CatalogSchema = z.object({
  modules: z.array(z.object({
    number: z.string().regex(/^[1-9]\d{2}$/),
    version: z.number().int().min(1),
    title: z.string().min(1),
    pilot: z.boolean(),
  })),
});

/** @typedef {{ number: string, version: number, title: string, pilot: boolean }} CatalogEntry */
/** @typedef {Map<string, CatalogEntry>} Catalog */

/**
 * Lädt den Katalog. Fehlt die Datei, ist er leer; ist sie kaputt, bricht der Start ab.
 * @param {string} file
 * @returns {Catalog}
 */
export function loadCatalog(file) {
  if (!fs.existsSync(file)) return new Map();
  const parsed = CatalogSchema.parse(JSON.parse(fs.readFileSync(file, 'utf8')));
  return new Map(parsed.modules.map((entry) => [entry.number, entry]));
}

/**
 * Link auf die offizielle Modulseite. Immer mit Version: ohne Version landet man dort auf einer 404.
 * @param {string} number
 * @param {number} version
 */
export function officialModuleUrl(number, version) {
  return `https://www.modulbaukasten.ch/module/${number}/${version}/de-DE`;
}

/**
 * Passt eine gelesene Modulbeschreibung zum Pilot? Gibt den Grund zurück, wenn nicht.
 * Angenommen wird genau die Fassung, die für Informatiker/in EFZ 2021 gilt: Katalogversion 4
 * heisst «4.0»; eine Zwischenfassung wie «4.1» ist eine andere Beschreibung.
 * @param {{ number: string, language: string, versionLabel: string }} module
 * @param {CatalogEntry | undefined} entry
 * @returns {string | null}
 */
export function importProblem(module, entry) {
  if (!entry) return `M${module.number} steht nicht im Katalog.`;
  if (module.language !== 'de') return `Sprache ${module.language}: Für den Pilot nur deutsche Fassungen.`;
  if (module.versionLabel !== `${entry.version}.0`) {
    return `Version ${module.versionLabel} gilt nicht für Informatiker/in EFZ 2021; dort gilt Version ${entry.version}.0.`;
  }
  return null;
}
