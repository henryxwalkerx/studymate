// Spielt Übungsrunden über die echte HTTP-Schnittstelle und zeigt, was die Lern-Engine tut:
// Wiederholung falscher Antworten am Rundenende, Aufstieg der Stufen, Rundenende.
// Läuft gegen einen eigenen Server mit Temp-Datenbank und den synthetischen Testfragen (Modul 901);
// echte Daten und Inhalte des Modulbaukastens kommen nicht vor.
//
// Aufruf: node tools/play-round.js
import { randomUUID } from 'node:crypto';
import { saveQuestions } from '../server/practice/questions.js';
import { QUESTIONS_901, correctChoice, wrongChoice } from '../test/fixtures/questions-901.js';
import { cookiesFrom, request, startTestServer } from '../test/helpers/test-server.js';

const STAGES = ['neu', 'vertraut', 'gemeistert'];

const server = await startTestServer();
try {
  saveQuestions(server.app.db, { source: 'dev', reviewed: false, keyPrefix: 'demo:901-2', data: QUESTIONS_901 });
  const headers = { 'Content-Type': 'application/json', Origin: server.origin };
  const guest = await request(server.port, 'POST', '/api/auth/sign-in/anonymous', { headers, body: '{}' });
  const cookie = cookiesFrom(guest.headers);
  console.log('Gast angelegt. Modul 901 (synthetisch): 12 Fragen zu 3 Handlungszielen.\n');

  /**
   * Eine Runde spielen. wrongOnFirstVisit: Fragen, die beim ersten Mal falsch beantwortet werden.
   * @param {number} number
   * @param {Set<number>} wrongOnFirstVisit Nummern der Testfragen
   */
  const playRound = async (number, wrongOnFirstVisit) => {
    const started = await request(server.port, 'POST', '/api/practice/rounds', { headers: { ...headers, Cookie: cookie }, body: '{"module":"901"}' });
    let { round } = started.json;
    if (!round) {
      console.log(`Runde ${number}: keine Runde (${started.json.reason === 'all_mastered' ? 'alles gemeistert' : started.json.reason})`);
      return false;
    }
    console.log(`Runde ${number}: ${round.total} Fragen`);
    while (round.current) {
      const current = round.current;
      const n = Number(/Testfrage (\d+)/.exec(current.prompt)?.[1]);
      const right = current.isRetry || !wrongOnFirstVisit.has(n);
      const choice = right ? correctChoice(current.options) : wrongChoice(current.options);
      const res = await request(server.port, 'POST', `/api/practice/rounds/${round.id}/answers`, {
        headers: { ...headers, Cookie: cookie }, body: JSON.stringify({ position: current.position, choice, clientId: randomUUID() }),
      });
      const { result } = res.json;
      // Warum eine richtige Antwort keine Stufe bringt (oder eine falsche nicht wiederkommt)
      let why = '';
      if (result.correct && result.stageAfter === result.stageBefore && result.stageBefore < 2) {
        why = result.isRetry ? ' (Wiederholung zählt nicht)' : ' (Lösung eben gesehen, zählt erst beim nächsten Mal)';
      }
      if (!result.correct && !result.repeatsLater && !result.isRetry) why = '; zu kurz vor dem Rundenende, kommt in der nächsten Runde';
      const stage = result.stageAfter === result.stageBefore
        ? `bleibt ${STAGES[result.stageAfter]}${why}`
        : `${STAGES[result.stageBefore]} → ${STAGES[result.stageAfter]}${result.correct ? '' : why}`;
      const label = `${String(current.position + 1).padStart(3)}. Testfrage ${String(n).padEnd(2)} (HZ ${current.objective.number})${current.isRetry ? ', Wiederholung' : ''}`;
      console.log(`${label.padEnd(38)} ${result.correct ? 'richtig' : 'falsch '}  Stufe ${stage}${result.repeatsLater ? '; kommt am Rundenende wieder' : ''}`);
      round = res.json.round;
    }
    const { summary } = round;
    console.log(`Rundenende: ${summary.correct} von ${summary.answered} richtig, ${summary.promoted} Stufen höher, ${summary.demoted} tiefer`);
    console.log(`  pro Handlungsziel: ${summary.objectives.map((/** @type {any} */ o) => `HZ ${o.number} ${o.correct}/${o.answered}`).join(', ')}\n`);
    return true;
  };

  await playRound(1, new Set([1, 4, 7]));
  await playRound(2, new Set([2]));
  for (let number = 3; number <= 8; number++) {
    if (!(await playRound(number, new Set()))) break;
  }
} finally {
  await server.stop();
}
