// Vergleicht die englische Fassung der festen Inhalte mit dem deutschen Original, ohne die Datenbank
// zu berühren. Nur lokal in ../local/inhalte/ (nicht im Repo):
//   Original:  quelle/ (Titel, Handlungsziele), fragen/, fertig/, ki/ (ältere KI-Fragen einzelner Module)
//   Englisch:  en/ziele/, en/fragen/, en/fertig/, en/ki/ mit denselben Dateinamen
// Gleich bleiben müssen Schlüssel, Reihenfolge, Handlungsziel, richtige Option und die Zahl der Punkte.
//
// Aufruf: node tools/check-translation.js [<modulnummer> …]   (ohne Angabe: alle Module)
import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { QuestionSchema, QuestionSetSchema } from '../server/practice/questions.js';
import { ContentSchema, TranslationSchema } from '../server/study/content.js';

const base = path.resolve(import.meta.dirname, '../../local/inhalte');
const wanted = process.argv.slice(2);
const files = fs.readdirSync(path.join(base, 'quelle')).filter((file) => file.endsWith('.json'))
  .filter((file) => wanted.length === 0 || wanted.includes(file.slice(1, 4)));
/** @param {string} folder @param {string} file */
const read = (folder, file) => JSON.parse(fs.readFileSync(path.join(base, folder, file), 'utf8'));

// Wörter, die es im Englischen nicht gibt; in «…» oder (…) darf ein deutscher Fachbegriff stehen; «MIT» ist die Lizenz
const GERMAN = /\b(und|oder|nicht|eine[rsnm]?|der|das|wird|werden|für|mit|auf|ist|sind|welche[rsn]?|warum|wenn|weil|dass|zum|zur|beim)\b/gi;
/** @param {string} text */
const germanWords = (text) => (text.replace(/\bMIT\b/g, ' ').replace(/«[^»]*»|"[^"]*"|“[^”]*”|'[^'\n]*'|\([^)]*\)/g, ' ').match(GERMAN) ?? []);

let bad = wanted.length > 0 ? wanted.length - files.length : 0;
for (const file of files) {
  /** @type {string[]} */
  const problems = [];
  /**
   * @template T
   * @param {string} folder
   * @param {z.ZodType<T>} schema
   */
  const load = (folder, schema) => {
    try {
      const raw = read(`en/${folder}`, file);
      const parsed = schema.safeParse(raw);
      if (parsed.success) return parsed.data;
      problems.push(`en/${folder}: ${z.prettifyError(parsed.error)}`);
    } catch (error) {
      problems.push(`en/${folder}: ${error instanceof Error ? error.message : error}`);
    }
    return null;
  };
  /** @param {string} where @param {unknown} value @param {unknown} expected */
  const same = (where, value, expected) => {
    if (JSON.stringify(value) !== JSON.stringify(expected)) problems.push(`${where}: ${JSON.stringify(value)} statt ${JSON.stringify(expected)}`);
  };
  /** @param {string} where @param {Array<string | null>} texts */
  const english = (where, texts) => {
    const words = germanWords(texts.filter(Boolean).join('\n'));
    if (words.length >= 2) problems.push(`${where}: klingt noch deutsch (${[...new Set(words)].join(', ')})`);
    if (/ß/.test(texts.join(''))) problems.push(`${where}: «ß»`);
  };
  /** @param {string} where @param {string} text @param {string} original */
  const length = (where, text, original) => {
    if (original.length > 60 && (text.length < original.length * 0.5 || text.length > original.length * 1.7)) problems.push(`${where}: Länge ${text.length} statt rund ${original.length} (gekürzt oder ergänzt?)`);
  };

  const source = read('quelle', file);
  const goals = load('ziele', TranslationSchema);
  if (goals) {
    same('ziele', [goals.module, goals.version], [source.module, source.version]);
    same('ziele', goals.objectives.map((item) => item.number), source.objectives.map((/** @type {any} */ item) => item.number));
    english('ziele', [goals.title, ...goals.objectives.map((item) => item.text)]);
  }
  /** @param {string} where @param {any[]} items @param {any[]} originals */
  const compareQuestions = (where, items, originals) => {
    same(`${where}: Schlüssel`, items.map((item) => item.key), originals.map((item) => item.key));
    for (const item of items) {
      const original = originals.find((/** @type {any} */ candidate) => candidate.key === item.key);
      if (!original) continue;
      same(`${where} ${item.key}`, [item.objective, item.correct, item.hint === null], [original.objective, original.correct, (original.hint ?? null) === null]);
      english(`${where} ${item.key}`, [item.prompt, ...item.options, item.explanation, item.hint]);
      length(`${where} ${item.key} prompt`, item.prompt, original.prompt);
      length(`${where} ${item.key} explanation`, item.explanation, original.explanation);
    }
  };
  const set = load('fragen', QuestionSetSchema);
  if (set) {
    same('fragen', [set.module, set.version, set.language], [source.module, source.version, 'en']);
    compareQuestions('fragen', set.questions, read('fragen', file).questions);
  }
  const content = load('fertig', ContentSchema);
  if (content) {
    const original = read('fertig', file);
    same('fertig', [content.module, content.version, content.language], [source.module, source.version, 'en']);
    same('written: Schlüssel', content.written.map((item) => item.key), original.written.map((/** @type {any} */ item) => item.key));
    same('terms: Schlüssel', content.terms.map((item) => item.key), original.terms.map((/** @type {any} */ item) => item.key));
    content.written.forEach((item, index) => {
      const before = original.written[index];
      same(`written ${item.key}`, [item.objective, item.keyPoints.length], [before?.objective, before?.keyPoints.length]);
      english(`written ${item.key}`, [item.prompt, item.modelAnswer, ...item.keyPoints]);
      length(`written ${item.key} modelAnswer`, item.modelAnswer, before?.modelAnswer ?? '');
    });
    for (const item of content.terms) english(`terms ${item.key}`, [item.term, item.explanation]);
  }
  let extra = 0;
  if (fs.existsSync(path.join(base, 'ki', file))) {
    const questions = load('ki', z.array(QuestionSchema.extend({ key: z.string().min(1) })));
    if (questions) compareQuestions('ki', questions, read('ki', file));
    extra = questions?.length ?? 0;
  }
  if (problems.length > 0) bad++;
  console.log(`${problems.length ? '✗' : '✓'} M${source.module} V${source.version}: ${set?.questions.length ?? 0} Fragen${extra ? ` und ${extra} ältere` : ''}, ${content?.written.length ?? 0} schriftlich, ${content?.terms.length ?? 0} Begriffe${problems.map((problem) => `\n    ${problem}`).join('')}`);
}
console.log(`${files.length} Module, ${bad} mit Fehlern`);
process.exitCode = bad > 0 ? 1 : 0;
