// Lässt die KI Übungsfragen für alle vorbereiteten Module des Pilots schreiben (oder nur für die
// genannten Nummern) und zeigt den Stand. Der Befehl stellt nur Jobs ein; schreiben tut der
// laufende StudyMate-Server mit seinem Runner (Tagesbudget, Pausen, Wiederaufnahme wie beim Knopf
// im Dashboard). Nochmals aufrufen zeigt den Fortschritt; gescheiterte Module starten neu.
// Die Jobs haben keine Person: kein Personenanteil am Budget, keine Tagesquote.
//
// Aufruf (mit den lokalen Einstellungen wie studymate.command):
//   node --env-file-if-exists=var/studymate.env tools/write-exercises.js [<nr> …]
import { createAi } from '../server/ai/client.js';
import { MIN_DAILY_BUDGET_USD, aiUsable, startExercisesForModules } from '../server/ai/exercises.js';
import { readConfig } from '../server/config.js';
import { migrate, openDatabase } from '../server/db.js';
import { MIGRATIONS } from '../server/migrations.js';
import { loadCatalog } from '../server/modules/catalog.js';

const config = readConfig(process.env);
/** @type {import('../server/ai/exercises.js').AiSettings} */
const settings = {
  ai: config.aiApiKey ? createAi({ apiKey: config.aiApiKey }) : null,
  off: config.aiOff,
  mbkConsent: config.mbkAiConsent,
  dailyBudgetUsd: config.aiDailyBudgetUsd,
  moduleExercises: config.aiModuleExercises,
};

const catalog = loadCatalog(config.catalogFile);
if (catalog.size === 0) {
  console.error(`Kein Modulkatalog gefunden (${config.catalogFile}). Zuerst: node tools/build-catalog.js`);
  process.exit(1);
}
const wanted = process.argv.slice(2).map((arg) => arg.replace(/^M/i, ''));
const unknown = wanted.filter((number) => !catalog.get(number)?.pilot);
if (unknown.length > 0) {
  console.error(`Nicht im Pilot-Katalog: ${unknown.map((number) => `M${number}`).join(', ')}`);
  process.exit(2);
}
const modules = [...catalog.values()].filter((entry) => entry.pilot && (wanted.length === 0 || wanted.includes(entry.number)));

if (!settings.moduleExercises || !aiUsable(settings)) {
  // Ohne Freigabe nichts einstellen, aber ehrlich sagen, woran es liegt
  const reasons = [
    !settings.moduleExercises && 'STUDYMATE_AI_MODULE_EXERCISES ist nicht «1» (Standard: feste Fragen, keine KI-Kosten)',
    !settings.ai && 'kein ANTHROPIC_API_KEY',
    !settings.mbkConsent && 'STUDYMATE_MBK_AI_CONSENT ist nicht «yes»',
    settings.off && 'Notschalter STUDYMATE_AI_OFF=1',
    settings.dailyBudgetUsd < MIN_DAILY_BUDGET_USD && `Tagesbudget ${settings.dailyBudgetUsd} USD (mindestens ${MIN_DAILY_BUDGET_USD})`,
  ].filter(Boolean);
  console.error(`Die KI ist nicht eingerichtet: ${reasons.join(', ')}. Es wurde nichts eingestellt.`);
  process.exit(1);
}

const db = openDatabase(config.dbFile);
migrate(db, MIGRATIONS);
const results = startExercisesForModules(db, settings, modules);
db.close();

/** @type {Record<string, string>} */
const LABELS = {
  none: 'noch nichts', queued: 'eingestellt', running: 'läuft', waiting: 'wartet', done: 'fertig', failed: 'gescheitert',
};
let started = 0;
let done = 0;
let questions = 0;
for (const { number, started: isNew, status } of results) {
  if (!status) {
    console.log(`  M${number}: Modulbeschreibung fehlt (zuerst tools/import-module.js)`);
    continue;
  }
  if (isNew) started++;
  if (status.state === 'done') done++;
  questions += status.written;
  const extra = [
    status.error && `(${status.error})`,
    status.retryAt && `bis ${new Date(status.retryAt).toLocaleString('de-CH', { timeZone: 'Europe/Zurich' })}`,
  ].filter(Boolean).join(' ');
  console.log(`${isNew ? '+' : ' '} M${number}: ${LABELS[status.state] ?? status.state}, ${status.objectivesDone}/${status.objectivesTotal} Handlungsziele, ${status.written} Fragen${extra ? ` ${extra}` : ''}`);
}
console.log(`\n${results.length} Module: ${done} fertig, ${started} neu eingestellt, ${questions} Fragen bisher. Tagesbudget ${settings.dailyBudgetUsd} USD.`);
if (started > 0) console.log('Die Fragen schreibt der laufende StudyMate-Server (studymate.command). Nochmals aufrufen zeigt den Stand.');
