// Spielt Übungsrunden über die echte HTTP-Schnittstelle und zeigt, was die Lern-Engine tut:
// Wiederholung am Rundenende (und wann nicht), Aufstieg, Sperre «Lösung eben gesehen»,
// Rückstufung, «gemeistert» erst in einer späteren Runde, Rundenende, alles gemeistert.
// Eigener Server mit Temp-Datenbank und den synthetischen Testfragen (Modul 901); echte Daten und
// Inhalte des Modulbaukastens kommen nicht vor. Der Zufall hat einen festen Startwert, damit jeder
// Lauf dasselbe zeigt.
//
// Aufruf: node tools/play-round.js
import { randomUUID } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { saveQuestions } from '../server/practice/questions.js';
import { QUESTIONS_901, correctChoice, wrongChoice } from '../test/fixtures/questions-901.js';
import { cookiesFrom, request, startTestServer } from '../test/helpers/test-server.js';

const STAGES = ['neu', 'vertraut', 'gemeistert'];
/** Startwert, mit dem alle Fälle in den ersten Runden vorkommen (tools/play-round.js prüft das selbst) */
export const DEMO_SEED = 4;

/**
 * Zufall mit Startwert (mulberry32)
 * @param {number} seed
 */
function seeded(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** @param {number} count @param {string} one @param {string} many */
const plural = (count, one, many) => `${count} ${count === 1 ? one : many}`;

/**
 * Spielt die Demo. Plan: In Runde 1 sind die dritte Antwort (kommt wieder) und die vorletzte der
 * dann längeren Runde falsch (kommt nicht mehr); in Runde 2 ist die erste vertraute Frage falsch
 * (Rückstufung); sonst alles richtig.
 * @param {{ seed?: number, print?: (line: string) => void }} [options]
 * @returns {Promise<Set<string>>} welche Fälle vorkamen
 */
export async function playDemo({ seed = DEMO_SEED, print = () => {} } = {}) {
  /** @type {Set<string>} */
  const seen = new Set();
  const server = await startTestServer({ random: seeded(seed) });
  try {
    saveQuestions(server.app.db, { source: 'dev', reviewed: false, keyPrefix: 'demo:901-2', data: QUESTIONS_901 });
    const headers = { 'Content-Type': 'application/json', Origin: server.origin };
    const guest = await request(server.port, 'POST', '/api/auth/sign-in/anonymous', { headers, body: '{}' });
    const cookie = cookiesFrom(guest.headers);
    print('Gast angelegt. Modul 901 (synthetisch): 12 Fragen zu 3 Handlungszielen.\n');
    /** @type {Map<number, number>} Stufe pro Testfrage, wie die Antworten sie melden */
    const stages = new Map();
    let demoted = false;

    for (let number = 1; number <= 10; number++) {
      const started = await request(server.port, 'POST', '/api/practice/rounds', { headers: { ...headers, Cookie: cookie }, body: '{"module":"901"}' });
      let { round } = started.json;
      if (!round) {
        print(`Runde ${number}: keine Runde mehr (${started.json.reason === 'all_mastered' ? 'alles gemeistert' : started.json.reason})`);
        seen.add('all-mastered');
        break;
      }
      print(`Runde ${number}: ${plural(round.total, 'Frage', 'Fragen')}`);
      while (round.current) {
        const current = round.current;
        const n = Number(/Testfrage (\d+)/.exec(current.prompt)?.[1]);
        let right = true;
        if (number === 1 && !current.isRetry && (current.position === 2 || current.position === round.total - 2)) right = false;
        if (number === 2 && !current.isRetry && !demoted && stages.get(n) === 1) {
          right = false;
          demoted = true;
        }
        const choice = right ? correctChoice(current.options) : wrongChoice(current.options);
        const res = await request(server.port, 'POST', `/api/practice/rounds/${round.id}/answers`, {
          headers: { ...headers, Cookie: cookie }, body: JSON.stringify({ position: current.position, choice, clientId: randomUUID() }),
        });
        const { result } = res.json;
        stages.set(n, result.stageAfter);

        let note = '';
        if (result.correct && result.stageAfter === result.stageBefore && result.stageBefore < 2) {
          note = result.isRetry ? ' (Wiederholung zählt nicht)' : ' (Lösung eben gesehen, zählt erst beim nächsten Mal)';
          seen.add(result.isRetry ? 'retry-no-promotion' : 'just-seen');
        }
        if (!result.correct && result.repeatsLater) {
          note = '; kommt am Rundenende wieder';
          seen.add('repeat');
        } else if (!result.correct && !result.isRetry) {
          note = '; zu kurz vor dem Rundenende, kommt in einer späteren Runde wieder';
          seen.add('no-repeat');
        }
        if (result.stageAfter < result.stageBefore) seen.add('demoted');
        if (result.stageAfter === 2 && result.stageBefore === 1) seen.add('mastered');
        const stage = result.stageAfter === result.stageBefore
          ? `bleibt ${STAGES[result.stageAfter]}`
          : `${STAGES[result.stageBefore]} → ${STAGES[result.stageAfter]}`;
        const label = `${String(current.position + 1).padStart(3)}. Testfrage ${String(n).padEnd(2)} (HZ ${current.objective.number})${current.isRetry ? ', Wiederholung' : ''}`;
        print(`${label.padEnd(38)} ${result.correct ? 'richtig' : 'falsch '}  Stufe ${stage}${note}`);
        round = res.json.round;
      }
      const { summary } = round;
      print(`Rundenende: ${summary.correct} von ${summary.answered} richtig, ${plural(summary.promoted, 'Frage', 'Fragen')} eine Stufe höher, ${plural(summary.demoted, 'Frage', 'Fragen')} tiefer`);
      print(`  pro Handlungsziel: ${summary.objectives.map((/** @type {any} */ o) => `HZ ${o.number} ${o.correct}/${o.answered}`).join(', ')}\n`);
    }
  } finally {
    await server.stop();
  }
  return seen;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const seen = await playDemo({ print: (line) => console.log(line) });
  const expected = ['repeat', 'no-repeat', 'retry-no-promotion', 'just-seen', 'demoted', 'mastered', 'all-mastered'];
  const missing = expected.filter((item) => !seen.has(item));
  if (missing.length) {
    console.error(`Die Demo zeigt nicht alle Fälle (fehlt: ${missing.join(', ')}). DEMO_SEED anpassen.`);
    process.exitCode = 1;
  }
}
