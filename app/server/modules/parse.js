// Liest eine Modulidentifikation (PDF aus dem Modulbaukasten) deterministisch, ohne KI.
// Grundlage ist der Parser-Prototyp aus Phase 1, der in einer Stichprobe von 9 PDFs alle
// vergleichbaren Handlungsziele zeichengleich zur Website gelesen hat. Das Ergebnis prüft zod:
// Nummer, Version, Sprache und lückenlose Handlungsziele 1..n. Auffälligkeiten in den Daten
// (z. B. doppelte Kenntnisnummern) werden als Warnung gemeldet, nicht still korrigiert.
import { extractText, getDocumentProxy } from 'unpdf';
import { z } from 'zod';

/** Beschriftungen je Sprache (DE/FR belegt, IT nach Stichprobe) */
const LABELS = {
  de: {
    head: 'Modulidentifikation', number: 'Modulnummer', title: 'Titel', competence: 'Kompetenz', goals: 'Handlungsziele',
    field: 'Kompetenzfeld', object: 'Objekt', version: 'Modulversion', date: '(?:Publiziert am|Erstellt am)',
    knowledge: 'Handlungsnotwendige Kenntnisse', footer: /^© ICT-Berufsbildung Schweiz.*Seite \d+ von \d+$/,
  },
  fr: {
    head: 'Identification du module', number: 'Numéro de module', title: 'Titre', competence: 'Compétence',
    goals: 'Objectifs opérationnels', field: 'Domaine de compétence', object: 'Objet', version: 'Version du module',
    date: '(?:Publié le|Créé le)', knowledge: 'Connaissances opérationnelles nécessaires',
    footer: /^© ICT-Berufsbildung Schweiz.*Page \d+ de \d+$/,
  },
  it: {
    head: 'Identificazione del modulo', number: 'Numero del modulo', title: 'Titolo', competence: 'Competenza',
    goals: 'Obiettivi operativi', field: 'Campo di competenza', object: 'Oggetto', version: 'Versione del modulo',
    date: '(?:Pubblicato il|Creato il)', knowledge: 'Conoscenze operative necessarie',
    footer: /^© ICT-Berufsbildung Schweiz.*Pagina \d+ di \d+$/,
  },
};
/** Vor diesen Wörtern bleibt ein Trennstrich am Zeilenende stehen («Informatik- und …») */
const KEEP_HYPHEN_BEFORE = new Set(['und', 'oder', 'bzw.', 'sowie', 'resp.', 'et', 'ou', 'e', 'o']);

export const ModuleDescriptionSchema = z.object({
  language: z.enum(['de', 'fr', 'it']),
  number: z.string().regex(/^[1-9]\d{2}$/),
  versionLabel: z.string().regex(/^\d+(\.\d+)?$/),
  version: z.number().int().min(1),
  title: z.string().min(1),
  competence: z.string().min(1),
  competenceField: z.string().nullable(),
  object: z.string().nullable(),
  published: z.string().regex(/^\d{2}\.\d{2}\.\d{4}$/).nullable(),
  objectives: z.array(z.object({
    number: z.number().int().min(1),
    text: z.string().min(1),
    knowledge: z.array(z.object({ number: z.string().regex(/^\d{1,2}\.\d{1,2}$/), text: z.string().min(1) })),
  })).min(1).refine((goals) => goals.every((goal, index) => goal.number === index + 1), 'Handlungsziele nicht lückenlos ab 1'),
  warnings: z.array(z.string()),
});

/** @typedef {z.infer<typeof ModuleDescriptionSchema>} ModuleDescription */

/**
 * Fügt Zeilen zusammen und löst Silbentrennung am Zeilenende auf.
 * @param {string[]} lines
 * @param {Set<string>} [vocabulary] Wörter des ganzen Dokuments: «DH-|CP» wird zu «DHCP», wenn
 *   «DHCP» auch sonst vorkommt; «IP-|Adressformat» und «LAN-|WAN» bleiben mit Bindestrich
 */
export function joinLines(lines, vocabulary = new Set()) {
  let out = '';
  for (const raw of lines) {
    const line = raw.trim();
    if (!line) continue;
    if (!out) {
      out = line;
      continue;
    }
    if (out.endsWith('-')) {
      const nextWord = line.split(/\s+/)[0];
      const before = /([\p{L}\p{N}]+)-$/u.exec(out)?.[1];
      const after = /^[\p{L}\p{N}]+/u.exec(line)?.[0];
      if (KEEP_HYPHEN_BEFORE.has(nextWord)) out += ` ${line}`; // «Informatik- und»
      else if (/^\p{Ll}/u.test(line)) out = out.slice(0, -1) + line; // «installie-|rende» → «installierende»
      else if (before && after && vocabulary.has(before + after)) out = out.slice(0, -1) + line; // «DH-|CP» → «DHCP»
      else out += line; // «IP-|Adressformat» → «IP-Adressformat»
    } else {
      out += ` ${line}`;
    }
  }
  return out.replace(/\s+/g, ' ').trim();
}

/** @param {string} text */
const escapeRegex = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * @param {string} text
 * @param {string} start
 * @param {string} end
 */
function between(text, start, end) {
  const match = new RegExp(`(?:^|\\n)${start}\\s+([\\s\\S]*?)\\n${end}(?:\\s|$)`).exec(text);
  return match ? match[1] : null;
}

/**
 * Liest die Felder aus dem Text der Seiten (eine Zeichenkette pro Seite).
 * @param {string[]} pages
 * @returns {ModuleDescription}
 */
export function parseModuleText(pages) {
  /** @type {string[]} */
  const warnings = [];
  // Die Überschrift muss die erste Zeile sein; irgendwo im Text genügt nicht (fremde PDFs)
  const firstLine = (pages[0] ?? '').split('\n').map((line) => line.trim()).find(Boolean) ?? '';
  const language = /** @type {Array<keyof typeof LABELS>} */ (Object.keys(LABELS))
    .find((lang) => firstLine === LABELS[lang].head);
  if (!language) throw new Error('Unbekanntes Layout: keine Modulidentifikation erkannt.');
  const L = LABELS[language];
  const first = pages[0];
  /** Alle Wörter des Dokuments, für die Trennung von Abkürzungen über den Zeilenumbruch */
  const vocabulary = new Set(pages.join('\n').match(/[\p{L}\p{N}]+/gu) ?? []);
  /** @param {string | null} block */
  const join = (block) => joinLines((block ?? '').split('\n'), vocabulary);

  const number = new RegExp(`${escapeRegex(L.number)}\\s+(\\d{3})`).exec(first)?.[1] ?? '';
  const title = join(between(first, escapeRegex(L.title), escapeRegex(L.competence)));
  const competence = join(between(first, escapeRegex(L.competence), escapeRegex(L.goals)));
  const goalsBlock = between(first, escapeRegex(L.goals), escapeRegex(L.field)) ?? '';
  const competenceField = new RegExp(`${escapeRegex(L.field)}\\s+(.+)`).exec(first)?.[1]?.trim() ?? null;
  const object = join(between(first, escapeRegex(L.object), escapeRegex(L.version))) || null;
  const versionLabel = new RegExp(`${escapeRegex(L.version)}\\s+(\\d+(?:\\.\\d+)?)`).exec(first)?.[1] ?? '';
  const published = new RegExp(`${L.date}\\s+(\\d{2}\\.\\d{2}\\.\\d{4})`).exec(pages.join('\n'))?.[1] ?? null;

  // Handlungsziele: eine neue Zeile «<n> Text» nur, wenn n die erwartete nächste Nummer ist
  // (sonst würde z. B. «10 Arbeitsplätzen» am Zeilenanfang als Ziel 10 gelten)
  /** @type {Array<{ number: number, text: string, knowledge: Array<{ number: string, text: string }> }>} */
  const objectives = [];
  /** @type {string[] | null} */
  let buffer = null;
  for (const line of goalsBlock.split('\n')) {
    const match = /^(\d{1,2})\s+(.*)$/.exec(line.trim());
    if (match && Number(match[1]) === objectives.length + 1) {
      if (buffer) objectives[objectives.length - 1].text = joinLines(buffer, vocabulary);
      objectives.push({ number: Number(match[1]), text: '', knowledge: [] });
      buffer = [match[2]];
    } else if (buffer) {
      buffer.push(line);
    }
  }
  if (buffer) objectives[objectives.length - 1].text = joinLines(buffer, vocabulary);

  // Handlungsnotwendige Kenntnisse (ab Seite 2): Zuordnung über die Nummer «n.m», nicht über die Spalte
  /** @type {string[]} */
  const knowledgeLines = [];
  for (const page of pages.slice(1)) {
    let lines = page.split('\n');
    const repeatedHead = lines.findIndex((line) => line.trim() === L.number || line.startsWith(`${L.number} `));
    if (repeatedHead >= 0) lines = lines.slice(0, repeatedHead);
    for (const line of lines) {
      const trimmed = line.trim();
      if (trimmed === L.knowledge || L.footer.test(trimmed)) continue;
      if (new RegExp(`^${escapeRegex(L.version)}\\s|^${L.date}\\s`).test(trimmed)) continue;
      knowledgeLines.push(line);
    }
  }
  const knowledgePattern = /^(?:(\d{1,2})\s+)?(\d{1,2})\.(\d{1,2})\s+(.*)$/;
  const start = knowledgeLines.findIndex((line) => knowledgePattern.test(line.trim()));
  /** @type {Array<{ number: string, goal: number, column: number | null, lines: string[] }>} */
  const knowledge = [];
  /** @type {number | null} */
  let column = null;
  for (const line of start >= 0 ? knowledgeLines.slice(start) : []) {
    const match = knowledgePattern.exec(line.trim());
    if (match) {
      if (match[1]) column = Number(match[1]);
      knowledge.push({ number: `${match[2]}.${match[3]}`, goal: Number(match[2]), column, lines: [match[4]] });
    } else if (knowledge.length > 0) {
      knowledge[knowledge.length - 1].lines.push(line);
    }
  }
  const seen = new Set();
  for (const item of knowledge) {
    if (seen.has(item.number)) warnings.push(`Kenntnis ${item.number} kommt doppelt vor`);
    seen.add(item.number);
    if (item.column !== null && item.column !== item.goal) {
      warnings.push(`Kenntnis ${item.number} steht in der Tabelle unter Handlungsziel ${item.column}`);
    }
    const goal = objectives.find((objective) => objective.number === item.goal);
    if (goal) goal.knowledge.push({ number: item.number, text: joinLines(item.lines, vocabulary) });
    else warnings.push(`Kenntnis ${item.number} hat kein passendes Handlungsziel`);
  }

  const result = ModuleDescriptionSchema.safeParse({
    language,
    number,
    versionLabel,
    version: Number.parseInt(versionLabel, 10),
    title,
    competence,
    competenceField,
    object,
    published,
    objectives,
    warnings,
  });
  if (!result.success) {
    // Kurz statt eines ZodError-Dumps: welche Felder fehlen oder nicht passen
    const fields = [...new Set(result.error.issues.map((issue) => String(issue.path[0] ?? issue.message)))];
    throw new Error(`Unvollständige Modulidentifikation: ${fields.join(', ')} fehlt oder passt nicht.`);
  }
  return result.data;
}

/**
 * Liest den Text eines PDFs, eine Zeichenkette pro Seite.
 * @param {Uint8Array} bytes
 * @returns {Promise<string[]>}
 */
export async function extractPdfPages(bytes) {
  const header = new TextDecoder().decode(bytes.slice(0, 5));
  if (header !== '%PDF-') throw new Error('Keine PDF-Datei (Anfangsbytes fehlen).');
  // verbosity 0: nur echte Fehler, keine Schrift-Warnungen von pdf.js im Terminal
  const pdf = await getDocumentProxy(bytes, { verbosity: 0 });
  const { text } = await extractText(pdf, { mergePages: false });
  return /** @type {string[]} */ (text);
}
