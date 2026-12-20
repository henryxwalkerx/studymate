// Prüft vorbereitete Inhalte (feste Multiple-Choice-Fragen, schriftliche Aufgaben, Begriffe), ohne
// die Datenbank zu berühren. Die Dateien liegen nur lokal in ../local/inhalte/ (nicht im Repo):
//   quelle/mNNN-vV.json   Handlungsziele der Modulfassung
//   fragen/mNNN-vV.json   Multiple Choice (QuestionSetSchema)
//   fertig/mNNN-vV.json   schriftlicher Teil und Begriffe (ContentSchema)
// Die englische Fassung in en/ prüft tools/check-translation.js.
//
// Aufruf: node tools/check-content.js [<modulnummer> …]   (ohne Angabe: alle Module)
import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { QuestionSetSchema } from '../server/practice/questions.js';
import { ContentSchema } from '../server/study/content.js';

const MIN_QUESTIONS = 3;
const MIN_TERMS = 15;
const POSITION = /\b(erste|zweite|dritte|vierte|letzte)[nr]? (Option|Antwort|Variante)\b/i;
const base = path.resolve(import.meta.dirname, '../../local/inhalte');
const wanted = process.argv.slice(2);
const files = fs.readdirSync(path.join(base, 'quelle')).filter((file) => file.endsWith('.json'))
  .filter((file) => wanted.length === 0 || wanted.includes(file.slice(1, 4)));

/** @param {string} folder @param {string} file */
const read = (folder, file) => JSON.parse(fs.readFileSync(path.join(base, folder, file), 'utf8'));

let bad = wanted.filter((number) => !files.some((file) => file.slice(1, 4) === number)).length;
for (const number of wanted) if (!files.some((file) => file.slice(1, 4) === number)) console.error(`✗ M${number}: unbekannt`);
const sum = { questions: 0, written: 0, terms: 0 };
for (const file of files) {
  /** @type {string[]} */
  const problems = [];
  const source = /** @type {{ module: string, version: number, objectives: Array<{ number: number }> }} */ (read('quelle', file));
  const numbers = source.objectives.map((objective) => objective.number);
  /**
   * @template T
   * @param {string} folder
   * @param {z.ZodType<T>} schema
   * @returns {T | null}
   */
  const load = (folder, schema) => {
    try {
      const raw = read(folder, file);
      if (/ß/.test(JSON.stringify(raw))) problems.push(`${folder}: «ß» statt «ss»`);
      const parsed = schema.safeParse(raw);
      if (!parsed.success) {
        problems.push(`${folder}: ${z.prettifyError(parsed.error)}`);
        return null;
      }
      return parsed.data;
    } catch (error) {
      problems.push(`${folder}: ${error instanceof Error ? error.message : error}`);
      return null;
    }
  };
  const set = load('fragen', QuestionSetSchema);
  const content = load('fertig', ContentSchema);
  for (const [name, part] of /** @type {const} */ ([['fragen', set], ['fertig', content]])) {
    if (part && (part.module !== source.module || part.version !== source.version)) problems.push(`${name}: falsches Modul oder falsche Version`);
  }
  for (const number of numbers) {
    const questions = set?.questions.filter((question) => question.objective === number).length ?? 0;
    if (set && questions < MIN_QUESTIONS) problems.push(`Ziel ${number}: nur ${questions} Multiple-Choice-Fragen (mindestens ${MIN_QUESTIONS})`);
    if (content && !content.written.some((task) => task.objective === number)) problems.push(`Ziel ${number}: keine schriftliche Aufgabe`);
  }
  for (const item of [...(set?.questions ?? []), ...(content?.written ?? [])]) {
    if (!numbers.includes(item.objective)) problems.push(`${item.key}: Ziel ${item.objective} gibt es nicht`);
  }
  for (const { key, explanation, hint } of set?.questions ?? []) {
    if (POSITION.test(`${explanation} ${hint}`)) problems.push(`${key}: verweist auf die Position einer Option (die App mischt die Optionen)`);
  }
  if (content && content.terms.length < MIN_TERMS) problems.push(`nur ${content.terms.length} Begriffe (mindestens ${MIN_TERMS})`);
  sum.questions += set?.questions.length ?? 0;
  sum.written += content?.written.length ?? 0;
  sum.terms += content?.terms.length ?? 0;
  if (problems.length > 0) bad++;
  console.log(`${problems.length ? '✗' : '✓'} M${source.module} V${source.version}: ${set?.questions.length ?? 0} Fragen, ${content?.written.length ?? 0} schriftlich, ${content?.terms.length ?? 0} Begriffe${problems.map((problem) => `\n    ${problem}`).join('')}`);
}
console.log(`Summe: ${files.length} Module, ${sum.questions} Fragen, ${sum.written} schriftlich, ${sum.terms} Begriffe, ${bad} mit Fehlern`);
process.exitCode = bad > 0 ? 1 : 0;
