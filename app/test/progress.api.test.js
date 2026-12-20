// Fortschritt über die echte HTTP-Schnittstelle: GET /api/modules/901 liefert progress. Die Tests
// üben als Gast und mit Konto und führen ein eigenes Protokoll jeder Antwort; die Stufe jeder Frage
// rechnen sie nach den Lernregeln selbst nach (und vergleichen sie mit der Rückmeldung des Servers).
// Die erwarteten Zahlen entstehen von Hand aus diesem Protokoll, nie mit den Funktionen aus
// shared/progress.js. Was von der Uhr abhängt (Tage in Folge, Woche, Zürcher Tagesgrenzen,
// Prüfungsdatum um Mitternacht), prüft moduleProgress direkt mit fester Zeit auf derselben Datenbank.
// Neue und geänderte Fragen («added», «revised») samt Hinweis der Oberfläche (progress-parts.js)
// laufen je auf einem eigenen Server, weil sie den Fragensatz ändern.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import { objectiveStanding as renderObjectiveStanding } from '../public/js/progress-parts.js';
import { saveModule } from '../server/modules/store.js';
import { moduleProgress } from '../server/practice/progress.js';
import { saveQuestions } from '../server/practice/questions.js';
import { MODULE_901 } from './fixtures/module-901.js';
import { QUESTIONS_901, correctChoice, wrongChoice } from './fixtures/questions-901.js';
import { authClient } from './helpers/auth-client.js';
import { cookiesFrom, request, startTestServer } from './helpers/test-server.js';

/** @typedef {Awaited<ReturnType<typeof startTestServer>>} TestServer */
/** @typedef {'right' | 'wrong' | 'dont_know'} How */
/** @typedef {(n: number, isRetry: boolean, position: number) => How} Decide */

/** @type {TestServer} */
let server;

before(async () => {
  server = await startTestServer();
  saveQuestions(server.app.db, { source: 'dev', reviewed: false, keyPrefix: 'test:901-2', data: QUESTIONS_901 });
  // 904 mit eigenen Fragen: Antworten dort zählen für die Tage in Folge, sonst nicht für 901
  saveModule(server.app.db, { ...MODULE_901, number: '904', version: 1, versionLabel: '1.0', title: 'Testmodul Zweitmodul' },
    { sourceFile: 'module-904.js', sourceSha256: 'test' });
  saveQuestions(server.app.db, { source: 'dev', reviewed: false, keyPrefix: 'test:904-1', data: { ...QUESTIONS_901, module: '904', version: 1 } });
});

after(() => server.stop());

const { requestLink, lastToken, verify } = authClient(() => server);

// ---------------------------------------------------------------------------------------------
// Hilfen: Kalender von Hand, Anfragen wie der Browser, eigenes Protokoll
// ---------------------------------------------------------------------------------------------

const zurichFormat = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Zurich' });
/** Heutiger Tag in Zürich (JJJJ-MM-TT), unabhängig von shared/progress.js */
const zurichToday = () => zurichFormat.format(new Date());

/**
 * @param {string} day JJJJ-MM-TT
 * @param {number} n
 */
function dayPlus(day, n) {
  const [year, month, date] = day.split('-').map(Number);
  return new Date(Date.UTC(year, month - 1, date + n)).toISOString().slice(0, 10);
}

/**
 * Woche Montag bis Sonntag für jemanden, der nur heute geübt hat.
 * @param {string} today
 * @param {number} todayCount
 */
function weekByHand(today, todayCount) {
  const weekday = new Date(`${today}T12:00:00Z`).getUTCDay(); // 0 = Sonntag
  const monday = dayPlus(today, -((weekday + 6) % 7));
  return Array.from({ length: 7 }, (_, i) => {
    const day = dayPlus(monday, i);
    return { day, count: day < today ? 0 : day === today ? todayCount : null };
  });
}

/** Nummer der Testfrage aus dem Fragetext */
const questionNumber = (/** @type {string} */ prompt) => Number(/Testfrage (\d+)/.exec(prompt)?.[1]);

/** Handlungsziel der Testfrage n im Fixture (1, 2, 3, 1, 2, 3, …) */
const objectiveOf = (/** @type {number} */ n) => ((n - 1) % 3) + 1;

/**
 * Erwartete Zeile eines Handlungsziels.
 * @param {number} number
 * @param {number} questions
 * @param {number} mastered
 * @param {number} answered
 * @param {number} percent
 * @param {string} status
 * @param {number} [added] neue Fragen seit der ersten Antwort im Ziel (ohne ältere Fassung), unbeantwortet
 * @param {number} [revised] geänderte Fragen, deren alte Fassung die Person beantwortet hat, unbeantwortet
 */
const row = (number, questions, mastered, answered, percent, status, added = 0, revised = 0) => ({
  number, questions, mastered, answered, percent, status, added, revised,
});

/**
 * Anfragen wie der Browser an einen bestimmten Testserver.
 * @param {() => TestServer} getServer
 */
function clientFor(getServer) {
  /** @param {string} [cookie] */
  const jsonHeaders = (cookie) => ({ 'Content-Type': 'application/json', Origin: getServer().origin, ...(cookie ? { Cookie: cookie } : {}) });
  /**
   * @param {string} number
   * @param {string} [cookie]
   */
  const lookupModule = async (number, cookie) => {
    const res = await request(getServer().port, 'GET', `/api/modules/${number}`, { headers: cookie ? { Cookie: cookie } : {} });
    assert.equal(res.status, 200, res.text);
    return res.json;
  };
  return {
    lookupModule,
    async guest() {
      const res = await request(getServer().port, 'POST', '/api/auth/sign-in/anonymous', { headers: jsonHeaders(), body: '{}' });
      assert.equal(res.status, 200, res.text);
      return cookiesFrom(res.headers);
    },
    /**
     * Fortschritt in 901; prüft dabei, dass «today» der Zürcher Tag ist.
     * @param {string} [cookie]
     * @returns {Promise<any>}
     */
    async progress(cookie) {
      const dayBefore = zurichToday();
      const { progress } = await lookupModule('901', cookie);
      if (progress) assert.ok([dayBefore, zurichToday()].includes(progress.today), `today ${progress.today} ist der Zürcher Tag`);
      return progress;
    },
    /**
     * @param {string} cookie
     * @param {string | null} examDate
     */
    async setExamDate(cookie, examDate) {
      const res = await request(getServer().port, 'PUT', '/api/my-modules/901/exam-date', {
        headers: jsonHeaders(cookie), body: JSON.stringify({ examDate }),
      });
      assert.equal(res.status, 200, res.text);
    },
    /**
     * @param {string} cookie
     * @param {Record<string, unknown>} body
     */
    start(cookie, body) {
      return request(getServer().port, 'POST', '/api/practice/rounds', { headers: jsonHeaders(cookie), body: JSON.stringify(body) });
    },
    /**
     * @param {string} cookie
     * @param {string} roundId
     * @param {number} position
     * @param {number | null} choice
     */
    answer(cookie, roundId, position, choice) {
      return request(getServer().port, 'POST', `/api/practice/rounds/${roundId}/answers`, {
        headers: jsonHeaders(cookie), body: JSON.stringify({ position, choice, clientId: randomUUID() }),
      });
    },
  };
}

/** @typedef {ReturnType<typeof clientFor>} Client */

const main = clientFor(() => server);

/**
 * Eigenes Protokoll einer Person: jede Antwort in Reihenfolge und die Stufe jeder Frage, selbst
 * nachgerechnet nach den Lernregeln (richtig: neu → vertraut; vertraut → gemeistert erst in einer
 * anderen Runde, wenn die Runde, in der die Frage vertraut wurde, beendet ist; falsch: eine Stufe
 * zurück; Wiederholungen und eben gesehene Lösungen zählen nicht für den Aufstieg).
 */
class Protocol {
  constructor() {
    /** @type {Array<{ n: number, correct: boolean }>} */
    this.answers = [];
    /** @type {Map<number, { stage: number, familiarRound: string | null }>} */
    this.stages = new Map();
    /** @type {Set<string>} beendete Runden */
    this.finished = new Set();
  }

  /**
   * @param {{ n: number, correct: boolean, round: string, retry: boolean }} answer
   * @returns {number} erwartete Stufe danach
   */
  record({ n, correct, round, retry }) {
    const before = this.stages.get(n) ?? { stage: 0, familiarRound: null };
    const last = this.answers.findLastIndex((entry) => entry.n === n);
    // Lösung eben gesehen: zuletzt falsch und seither weniger als 2 andere Antworten
    const justSeen = last >= 0 && !this.answers[last].correct && this.answers.length - last - 1 < 2;
    let after = before;
    if (!correct) {
      const stage = Math.max(0, before.stage - 1);
      after = { stage, familiarRound: stage === 1 ? round : null };
    } else if (retry || justSeen) {
      after = before;
    } else if (before.stage === 0) {
      after = { stage: 1, familiarRound: round };
    } else if (before.stage === 1 && before.familiarRound !== round) {
      after = before.familiarRound !== null && this.finished.has(before.familiarRound)
        ? { stage: 2, familiarRound: before.familiarRound }
        : { stage: 1, familiarRound: round };
    }
    this.stages.set(n, after);
    this.answers.push({ n, correct });
    return after.stage;
  }

  /**
   * Konto und Gast zusammengeführt: Antworten des Kontos zuerst (sie kamen früher), pro Frage die
   * höhere Stufe.
   * @param {Protocol} account
   * @param {Protocol} guest
   */
  static merged(account, guest) {
    const merged = new Protocol();
    merged.answers = [...account.answers, ...guest.answers];
    for (const [n, state] of [...account.stages, ...guest.stages]) {
      if ((merged.stages.get(n)?.stage ?? -1) < state.stage) merged.stages.set(n, state);
    }
    return merged;
  }
}

/**
 * Spielt eine Runde ganz durch und schreibt jede Antwort ins Protokoll.
 * @param {Client} client
 * @param {string} cookie
 * @param {Protocol} protocol
 * @param {Decide} decide
 * @param {{ objective?: number, afterAnswer?: (inRound: number) => Promise<void> }} [options]
 * @returns {Promise<boolean>} false, wenn es keine Runde gab
 */
async function playRound(client, cookie, protocol, decide, { objective, afterAnswer } = {}) {
  const started = await client.start(cookie, objective === undefined ? { module: '901' } : { module: '901', objective });
  if (started.status === 200 && started.json.round === null) return false;
  assert.equal(started.status, 201, started.text);
  let round = started.json.round;
  let inRound = 0;
  while (round.current) {
    const { position, isRetry, prompt, options } = round.current;
    const n = questionNumber(prompt);
    const how = decide(n, isRetry, position);
    const choice = how === 'right' ? correctChoice(options) : how === 'wrong' ? wrongChoice(options) : null;
    const res = await client.answer(cookie, round.id, position, choice);
    assert.equal(res.status, 200, res.text);
    assert.equal(res.json.result.correct, how === 'right');
    const expected = protocol.record({ n, correct: how === 'right', round: round.id, retry: isRetry });
    assert.equal(res.json.result.stageAfter, expected, `Frage ${n}: Stufe nach eigener Rechnung`);
    round = res.json.round;
    inRound++;
    if (afterAnswer) await afterAnswer(inRound);
  }
  assert.equal(round.finished, true);
  protocol.finished.add(round.id);
  return true;
}

/**
 * Die Zahlen aus progress, die sich aus dem Protokoll ergeben.
 * @param {any} progress
 */
const numbers = (progress) => ({
  answered: progress.answered,
  correct: progress.correct,
  accuracy: progress.accuracy,
  objectives: progress.objectives,
  overall: progress.overall,
  topicsMastered: progress.topicsMastered,
  test: progress.test,
  readiness: progress.readiness,
});

/**
 * Erwartete Zahlen, von Hand aus dem Protokoll gerechnet (12 Fragen, je 4 pro Handlungsziel).
 * @param {Protocol} protocol
 * @param {{ date: string, daysLeft: number } | null} test
 */
function expectedNumbers(protocol, test) {
  const answered = protocol.answers.length;
  const correct = protocol.answers.filter((entry) => entry.correct).length;
  const objectives = [1, 2, 3].map((number) => {
    const answeredHere = protocol.answers.filter((entry) => objectiveOf(entry.n) === number).length;
    const mastered = [...protocol.stages].filter(([n, state]) => objectiveOf(n) === number && state.stage === 2).length;
    // 4 Fragen: jede gemeisterte ist genau 25 %; 80 % verlangt alle vier (drei sind erst 75 %)
    const status = answeredHere === 0 ? 'not_started' : mastered === 4 ? 'mastered' : 'in_progress';
    return row(number, 4, mastered, answeredHere, mastered * 25, status);
  });
  // Die Anteile sind ganze Zahlen (Vielfache von 25): der Mittelwert ist genau Summe / 3
  const overall = Math.floor(objectives.reduce((sum, entry) => sum + entry.percent, 0) / 3);
  const recentCorrect = protocol.answers.slice(-20).filter((entry) => entry.correct).length;
  const none = { answered, recentCorrect: null, percent: null };
  const readiness = !test ? { state: 'no_date', ...none }
    : test.daysLeft < 0 ? { state: 'passed', ...none }
      : answered < 20 ? { state: 'too_few_answers', ...none }
        : { state: 'ready', answered, recentCorrect, percent: Math.floor((overall * recentCorrect) / 20) };
  return {
    answered,
    correct,
    accuracy: answered === 0 ? null : Math.floor((correct * 100) / answered),
    objectives,
    overall,
    topicsMastered: objectives.filter((entry) => entry.status === 'mastered').length,
    test,
    readiness,
  };
}

/**
 * Woche und Tage in Folge für jemanden, der nur heute geübt hat.
 * @param {any} progress
 * @param {number} answeredToday
 */
function assertOnlyToday(progress, answeredToday) {
  assert.equal(progress.streak, answeredToday > 0 ? 1 : 0, 'Tage in Folge');
  assert.equal(progress.streakToday, answeredToday > 0);
  assert.deepEqual(progress.streakWeek.filter((/** @type {any} */ entry) => entry.active).map((/** @type {any} */ entry) => entry.day), answeredToday > 0 ? [progress.today] : []);
  assert.deepEqual(progress.week, weekByHand(progress.today, answeredToday));
}

// ---------------------------------------------------------------------------------------------
// Über die HTTP-Schnittstelle (echte Uhr)
// ---------------------------------------------------------------------------------------------

test('Ohne Session kein Fortschritt (progress null); ohne vorbereitetes Modul auch mit Session nicht', async () => {
  const anonymous = await main.lookupModule('901');
  assert.equal(anonymous.state, 'ready');
  assert.equal(anonymous.progress, null);
  const cookie = await main.guest();
  for (const number of ['902', '903', '999']) {
    assert.equal((await main.lookupModule(number, cookie)).progress, null, number);
  }
});

test('Frischer Gast: alles 0, accuracy null, alle Handlungsziele not_started, kein Prüfungsdatum', async () => {
  const cookie = await main.guest();
  const progress = await main.progress(cookie);
  assert.deepEqual(progress, {
    today: progress.today,
    answered: 0,
    correct: 0,
    accuracy: null,
    streak: 0,
    streakToday: false,
    streakWeek: weekByHand(progress.today, 0).map((/** @type {any} */ { day, count }) => ({ day, active: count === null ? null : false })),
    week: weekByHand(progress.today, 0),
    objectives: [row(1, 4, 0, 0, 0, 'not_started'), row(2, 4, 0, 0, 0, 'not_started'), row(3, 4, 0, 0, 0, 'not_started')],
    overall: 0,
    topicsMastered: 0,
    test: null,
    readiness: { state: 'no_date', answered: 0, recentCorrect: null, percent: null },
  });
  assert.ok(progress.week.every((/** @type {any} */ entry) => entry.count === null || entry.count === 0));
});

test('Gast übt Ziel für Ziel: Zahlen nach jeder Runde von Hand; Prüfungsdatum setzen, ändern, in die Vergangenheit, löschen', async () => {
  const cookie = await main.guest();
  const protocol = new Protocol();
  const today = zurichToday();
  const notStarted = (/** @type {number} */ number) => row(number, 4, 0, 0, 0, 'not_started');

  // Runde 1, Ziel 1, alles richtig: 4 Fragen vertraut, noch keine gemeistert
  await playRound(main, cookie, protocol, () => 'right', { objective: 1 });
  let progress = await main.progress(cookie);
  assert.deepEqual(numbers(progress), {
    answered: 4, correct: 4, accuracy: 100, overall: 0, topicsMastered: 0, test: null,
    objectives: [row(1, 4, 0, 4, 0, 'in_progress'), notStarted(2), notStarted(3)],
    readiness: { state: 'no_date', answered: 4, recentCorrect: null, percent: null },
  });

  // Prüfungsdatum in 10 Tagen, dann auf in 3 Tagen geändert: noch zu wenige Antworten
  await main.setExamDate(cookie, dayPlus(today, 10));
  progress = await main.progress(cookie);
  assert.deepEqual(progress.test, { date: dayPlus(today, 10), daysLeft: 10 });
  assert.deepEqual(progress.readiness, { state: 'too_few_answers', answered: 4, recentCorrect: null, percent: null });
  await main.setExamDate(cookie, dayPlus(today, 3));
  progress = await main.progress(cookie);
  assert.deepEqual(progress.test, { date: dayPlus(today, 3), daysLeft: 3 });
  const test3 = { date: dayPlus(today, 3), daysLeft: 3 };

  // Runde 2, Ziel 1, alles richtig: alle 4 gemeistert → 100 %, Overall 100 / 3 = 33
  await playRound(main, cookie, protocol, () => 'right', { objective: 1 });
  progress = await main.progress(cookie);
  assert.deepEqual(numbers(progress), {
    answered: 8, correct: 8, accuracy: 100, overall: 33, topicsMastered: 1, test: test3,
    objectives: [row(1, 4, 4, 8, 100, 'mastered'), notStarted(2), notStarted(3)],
    readiness: { state: 'too_few_answers', answered: 8, recentCorrect: null, percent: null },
  });

  // Runde 3, Ziel 2: erste Frage falsch (kommt am Ende wieder, dort richtig, ohne Aufstieg)
  await playRound(main, cookie, protocol, (n, isRetry, position) => (position === 0 ? 'wrong' : 'right'), { objective: 2 });
  progress = await main.progress(cookie);
  assert.deepEqual(numbers(progress), {
    // 12 von 13 richtig: 92.3 → 92
    answered: 13, correct: 12, accuracy: 92, overall: 33, topicsMastered: 1, test: test3,
    objectives: [row(1, 4, 4, 8, 100, 'mastered'), row(2, 4, 0, 5, 0, 'in_progress'), notStarted(3)],
    readiness: { state: 'too_few_answers', answered: 13, recentCorrect: null, percent: null },
  });

  // Runde 4, Ziel 2, alles richtig: 3 gemeistert (75 %, nicht mastered), die zuvor falsche wird vertraut
  await playRound(main, cookie, protocol, () => 'right', { objective: 2 });
  progress = await main.progress(cookie);
  assert.deepEqual(numbers(progress), {
    // 16 von 17: 94.1 → 94; Overall (100 + 75 + 0) / 3 = 58.3 → 58
    answered: 17, correct: 16, accuracy: 94, overall: 58, topicsMastered: 1, test: test3,
    objectives: [row(1, 4, 4, 8, 100, 'mastered'), row(2, 4, 3, 9, 75, 'in_progress'), notStarted(3)],
    readiness: { state: 'too_few_answers', answered: 17, recentCorrect: null, percent: null },
  });

  // Runde 5, Ziel 3: viermal «I don't know», die Wiederholungen falsch. Mitten in der Runde:
  // 19 Antworten reichen nicht, ab 20 ist die Test readiness da.
  /** @type {Record<number, any>} */
  const midway = {};
  await playRound(main, cookie, protocol, (n, isRetry) => (isRetry ? 'wrong' : 'dont_know'), {
    objective: 3,
    afterAnswer: async (inRound) => {
      if (inRound === 2 || inRound === 3) midway[inRound] = (await main.progress(cookie)).readiness;
    },
  });
  assert.deepEqual(midway[2], { state: 'too_few_answers', answered: 19, recentCorrect: null, percent: null });
  // Die ersten 20 Antworten: 16 richtig; 58 × 16 / 20 = 46.4 → 46
  assert.deepEqual(midway[3], { state: 'ready', answered: 20, recentCorrect: 16, percent: 46 });
  progress = await main.progress(cookie);
  // Die letzten 20 (Antworten 6–25): 3 + 4 + 4 richtig = 11; 58 × 11 / 20 = 31.9 → 31
  const ready = { state: 'ready', answered: 25, recentCorrect: 11, percent: 31 };
  assert.deepEqual(numbers(progress), {
    // 16 von 25: 64 %
    answered: 25, correct: 16, accuracy: 64, overall: 58, topicsMastered: 1, test: test3,
    objectives: [row(1, 4, 4, 8, 100, 'mastered'), row(2, 4, 3, 9, 75, 'in_progress'), row(3, 4, 0, 8, 0, 'in_progress')],
    readiness: ready,
  });
  // Gegenprobe: das eigene Protokoll ergibt dieselben Zahlen
  assert.deepEqual(numbers(progress), expectedNumbers(protocol, test3));
  assertOnlyToday(progress, 25);

  // Prüfung heute: 0 Tage, noch bereit
  await main.setExamDate(cookie, today);
  progress = await main.progress(cookie);
  assert.deepEqual(progress.test, { date: today, daysLeft: 0 });
  assert.deepEqual(progress.readiness, ready);

  // Vor 30 Tagen (im erlaubten Bereich): vorbei
  await main.setExamDate(cookie, dayPlus(today, -30));
  progress = await main.progress(cookie);
  assert.deepEqual(progress.test, { date: dayPlus(today, -30), daysLeft: -30 });
  assert.deepEqual(progress.readiness, { state: 'passed', answered: 25, recentCorrect: null, percent: null });

  // Gelöscht: kein Datum, keine Test readiness
  await main.setExamDate(cookie, null);
  progress = await main.progress(cookie);
  assert.equal(progress.test, null);
  assert.deepEqual(progress.readiness, { state: 'no_date', answered: 25, recentCorrect: null, percent: null });
  assert.equal(progress.overall, 58, 'das Datum ändert den Fortschritt nicht');
});

/** Antwortmuster über ganze Runden: Fehler, «I don't know», falsche Wiederholungen, Fehler ganz am Ende */
/** @type {Decide[]} */
const PATTERNS = [
  (n, isRetry) => (isRetry ? 'right' : n % 4 === 0 ? 'wrong' : n % 5 === 0 ? 'dont_know' : 'right'),
  (n, isRetry) => (isRetry ? 'wrong' : n % 3 === 0 ? 'wrong' : 'right'),
  () => 'right',
  // Falsch auf den letzten Plätzen: keine Wiederholung mehr, die Lösung ist eben gesehen
  (n, isRetry, position) => (!isRetry && position >= 8 ? 'wrong' : 'right'),
  () => 'right',
];

test('Gast über fünf ganze Runden mit Fehlern und Wiederholungen: alle Zahlen wie von Hand gerechnet', async () => {
  const cookie = await main.guest();
  const protocol = new Protocol();
  const examDate = dayPlus(zurichToday(), 5);
  await main.setExamDate(cookie, examDate);
  /** @type {Set<string>} */
  const states = new Set();
  for (const decide of PATTERNS) {
    if (!(await playRound(main, cookie, protocol, decide))) break;
    const progress = await main.progress(cookie);
    assert.deepEqual(numbers(progress), expectedNumbers(protocol, { date: examDate, daysLeft: 5 }), `nach ${protocol.answers.length} Antworten`);
    assertOnlyToday(progress, protocol.answers.length);
    states.add(progress.readiness.state);
    for (const objective of progress.objectives) states.add(objective.status);
  }
  assert.ok(protocol.answers.length >= 20, 'genug Antworten für die Test readiness');
  assert.ok(states.has('too_few_answers') && states.has('ready') && states.has('in_progress'), [...states].join(', '));
});

test('Zwei Personen: Jede sieht nur ihre eigenen Zahlen und ihr eigenes Prüfungsdatum', async () => {
  const first = await main.guest();
  const second = await main.guest();
  const firstProtocol = new Protocol();
  const secondProtocol = new Protocol();
  await playRound(main, first, firstProtocol, () => 'right', { objective: 1 });
  await main.setExamDate(first, dayPlus(zurichToday(), 20));
  const firstBefore = await main.progress(first);
  assert.deepEqual(numbers(firstBefore), expectedNumbers(firstProtocol, { date: dayPlus(zurichToday(), 20), daysLeft: 20 }));

  // Die zweite Person übt eine ganze Runde, alles falsch
  await playRound(main, second, secondProtocol, () => 'wrong');
  assert.deepEqual(await main.progress(first), firstBefore, 'die erste Person sieht nichts davon');
  const secondProgress = await main.progress(second);
  assert.deepEqual(numbers(secondProgress), expectedNumbers(secondProtocol, null));
  assert.equal(secondProgress.correct, 0);
  assert.equal(secondProgress.accuracy, 0, '0 richtige: 0 %, nicht null');
  assertOnlyToday(secondProgress, secondProtocol.answers.length);

  // Eine dritte Person beginnt bei null
  const third = await main.progress(await main.guest());
  assert.equal(third.answered, 0);
  assert.equal(third.streak, 0);
  assert.ok(third.objectives.every((/** @type {any} */ entry) => entry.status === 'not_started'));
});

test('Echtes Konto: dieselben Zahlen wie von Hand gerechnet, mit Prüfungsdatum morgen', async () => {
  assert.equal((await requestLink('progress.konto@stu.gbchur.ch')).status, 200);
  const verified = await verify(lastToken());
  assert.equal(verified.status, 302);
  const cookie = cookiesFrom(verified.headers);
  const module = await main.lookupModule('901', cookie);
  assert.equal(module.isGuest, false);
  assert.deepEqual(numbers(module.progress), expectedNumbers(new Protocol(), null));

  const protocol = new Protocol();
  const examDate = dayPlus(zurichToday(), 1);
  await main.setExamDate(cookie, examDate);
  for (const decide of PATTERNS.slice(0, 3)) {
    await playRound(main, cookie, protocol, decide);
    const progress = await main.progress(cookie);
    assert.deepEqual(numbers(progress), expectedNumbers(protocol, { date: examDate, daysLeft: 1 }));
    assertOnlyToday(progress, protocol.answers.length);
  }
});

test('Gast meldet sich mit neuem Konto an: Fortschritt, Prüfungsdatum und Test readiness bleiben gleich', async () => {
  const cookie = await main.guest();
  const protocol = new Protocol();
  await playRound(main, cookie, protocol, PATTERNS[0]);
  await playRound(main, cookie, protocol, PATTERNS[1]);
  const examDate = dayPlus(zurichToday(), 7);
  await main.setExamDate(cookie, examDate);
  const asGuest = await main.progress(cookie);
  assert.deepEqual(numbers(asGuest), expectedNumbers(protocol, { date: examDate, daysLeft: 7 }));

  assert.equal((await requestLink('progress.gast@stu.gbchur.ch', cookie)).status, 200);
  const verified = await verify(lastToken(), cookie);
  assert.equal(verified.status, 302);
  const accountCookie = cookiesFrom(verified.headers, cookie);
  const asAccount = await main.lookupModule('901', accountCookie);
  assert.equal(asAccount.isGuest, false);
  assert.deepEqual(asAccount.progress, asGuest, 'alle Zahlen bleiben, auch Woche und Tage in Folge');
});

test('Gast meldet sich bei einem Konto mit eigenen Antworten an: Antworten zählen zusammen, die höhere Stufe gilt', async () => {
  const email = 'progress.bestand@stu.gbchur.ch';
  assert.equal((await requestLink(email)).status, 200);
  const accountCookie = cookiesFrom((await verify(lastToken())).headers);
  const accountProtocol = new Protocol();
  await playRound(main, accountCookie, accountProtocol, PATTERNS[1]);
  assert.deepEqual(numbers(await main.progress(accountCookie)), expectedNumbers(accountProtocol, null));

  // Ein anderer Browser: Gast übt zwei Runden und setzt ein Prüfungsdatum, dann Anmeldung beim Konto
  const guestCookie = await main.guest();
  const guestProtocol = new Protocol();
  await playRound(main, guestCookie, guestProtocol, () => 'right');
  await playRound(main, guestCookie, guestProtocol, PATTERNS[0]);
  const examDate = dayPlus(zurichToday(), 12);
  await main.setExamDate(guestCookie, examDate);
  assert.equal((await requestLink(email, guestCookie)).status, 200);
  const verified = await verify(lastToken(), guestCookie);
  assert.equal(verified.status, 302);
  const mergedCookie = cookiesFrom(verified.headers, guestCookie);

  const progress = await main.progress(mergedCookie);
  const merged = Protocol.merged(accountProtocol, guestProtocol);
  assert.deepEqual(numbers(progress), expectedNumbers(merged, { date: examDate, daysLeft: 12 }));
  assert.equal(progress.answered, accountProtocol.answers.length + guestProtocol.answers.length);
  assertOnlyToday(progress, progress.answered);
});

// ---------------------------------------------------------------------------------------------
// Mit fester Uhr direkt auf der Datenbank des Servers
// ---------------------------------------------------------------------------------------------

/** @param {string} id */
function insertUser(id) {
  const now = new Date().toISOString();
  server.app.db.prepare(`INSERT INTO "user" (id, name, email, emailVerified, createdAt, updatedAt, isAnonymous)
    VALUES (?, '', ?, 0, ?, ?, 1)`).run(id, `${id}@anon.invalid`, now, now);
}

/**
 * ID der Testfrage n in 901 (Version 2) oder 904 (Version 1).
 * @param {'901' | '904'} module
 * @param {number} n
 */
function questionId(module, n) {
  const key = module === '901' ? `test:901-2:t${n}` : `test:904-1:t${n}`;
  const found = server.app.db.prepare('SELECT id FROM question WHERE source_key = ?').get(key);
  assert.ok(found, key);
  return Number(found.id);
}

/**
 * Antworten mit festen Zeitpunkten direkt ins Protokoll, in dieser Reihenfolge (eine Runde pro Aufruf).
 * @param {string} userId
 * @param {'901' | '904'} module
 * @param {Array<{ at: string, n?: number, correct?: boolean }>} answers
 */
function insertAnswers(userId, module, answers) {
  const db = server.app.db;
  const roundId = randomUUID().replaceAll('-', '').slice(0, 22);
  db.prepare(`INSERT INTO practice_round (id, user_id, module_number, module_version, objective_number, created_at, finished_at)
    VALUES (?, ?, ?, ?, NULL, ?, ?)`).run(roundId, userId, module, module === '901' ? 2 : 1, answers[0].at, answers[answers.length - 1].at);
  const insert = db.prepare(`INSERT INTO answer (user_id, client_id, round_id, position, question_id, chosen_option, correct,
    stage_before, stage_after, repeat_added, answered_at) VALUES (?, ?, ?, ?, ?, ?, ?, 0, 0, 0, ?)`);
  answers.forEach(({ at, n = 1, correct = true }, position) => {
    insert.run(userId, randomUUID(), roundId, position, questionId(module, n), correct ? 0 : 1, correct ? 1 : 0, at);
  });
}

/**
 * Fortschritt in 901 zu einem festen Zeitpunkt.
 * @param {string} userId
 * @param {string} now ISO-Zeitpunkt
 * @param {string | null} [examDate]
 */
const progressAt = (userId, now, examDate = null) => moduleProgress(server.app.db, {
  userId, number: '901', version: 2, objectives: [1, 2, 3], examDate, now: new Date(now),
});

test('Tage in Folge mit fester Uhr: über alle Module, Zürcher Mitternacht, ohne Antwort heute bis gestern', () => {
  insertUser('streak-user');
  insertAnswers('streak-user', '901', [{ at: '2026-10-25T01:30:00.000Z' }]); // So 25.10., 02:30 MEZ (Umstellungstag)
  insertAnswers('streak-user', '901', [{ at: '2026-10-27T12:00:00.000Z' }]); // Di 27.10.
  insertAnswers('streak-user', '904', [{ at: '2026-10-27T23:00:00.000Z' }]); // Mi 28.10., 00:00 MEZ – nur in 904
  insertAnswers('streak-user', '901', [{ at: '2026-10-29T22:59:59.999Z' }]); // Do 29.10., 23:59:59 MEZ
  // Eine andere Person mit Antworten am 26. und 30.: zählt nicht mit
  insertUser('streak-other');
  insertAnswers('streak-other', '901', [{ at: '2026-10-26T12:00:00.000Z' }, { at: '2026-10-30T08:00:00.000Z' }]);

  assert.equal(progressAt('streak-user', '2026-10-30T10:00:00.000Z').streak, 3, '27., 28. (nur 904) und 29.; heute noch nichts');
  assert.equal(progressAt('streak-user', '2026-10-30T22:59:59.999Z').streak, 3, 'kurz vor Mitternacht: zählt noch bis gestern');
  assert.equal(progressAt('streak-user', '2026-10-30T23:00:00.000Z').streak, 0, 'Mitternacht: der 30. war ein ganzer Tag ohne Antwort');
  assert.equal(progressAt('streak-user', '2026-10-29T23:00:00.000Z').streak, 3, '30.10. 00:00: der 29. ist gestern');
  assert.equal(progressAt('streak-user', '2026-10-28T12:00:00.000Z').streak, 2, 'am 28.: heute (904) und gestern, der 26. fehlt');
  assert.equal(progressAt('streak-user', '2026-10-26T12:00:00.000Z').streak, 1, 'am 26.: nur gestern, der Umstellungstag');
  assert.equal(progressAt('streak-other', '2026-10-30T10:00:00.000Z').streak, 1);
  // Flammen der Woche (Mo 26.10. bis So 1.11.): Tage aus allen Modulen, künftige null
  const friday = progressAt('streak-user', '2026-10-30T10:00:00.000Z');
  assert.equal(friday.streakToday, false);
  assert.deepEqual(friday.streakWeek.map((entry) => entry.active), [false, true, true, true, false, null, null]);
  assert.equal(friday.streakWeek[0].day, '2026-10-26');
  assert.equal(progressAt('streak-user', '2026-10-28T12:00:00.000Z').streakToday, true, 'nur in 904 geantwortet, zählt auch');
  assert.equal(progressAt('streak-user', '2026-10-30T10:00:00.000Z').answered, 3, 'Antworten in 904 zählen nur für die Tage in Folge');
});

test('Woche mit fester Uhr: Montag bis Sonntag in Zürich, nur dieses Modul, künftige Tage null', () => {
  insertUser('week-user');
  insertAnswers('week-user', '901', [
    { at: '2026-10-25T22:59:59.999Z' }, // So 25.10., 23:59:59 MEZ: Vorwoche
    { at: '2026-10-25T23:00:00.000Z' }, // Mo 26.10., 00:00
    { at: '2026-10-26T12:00:00.000Z' },
    { at: '2026-10-26T16:00:00.000Z' },
    { at: '2026-10-28T22:59:59.999Z' }, // Mi 28.10., 23:59:59
    { at: '2026-10-28T23:00:00.000Z' }, // Do 29.10., 00:00
    { at: '2026-10-29T10:00:00.000Z' },
    { at: '2026-10-30T08:00:00.000Z' }, // Fr 30.10. (heute)
  ]);
  insertAnswers('week-user', '904', [{ at: '2026-10-27T10:00:00.000Z' }, { at: '2026-10-30T09:00:00.000Z' }]);
  const progress = progressAt('week-user', '2026-10-30T10:00:00.000Z');
  assert.equal(progress.today, '2026-10-30');
  assert.deepEqual(progress.week, [
    { day: '2026-10-26', count: 3 }, { day: '2026-10-27', count: 0 }, { day: '2026-10-28', count: 1 },
    { day: '2026-10-29', count: 2 }, { day: '2026-10-30', count: 1 }, { day: '2026-10-31', count: null },
    { day: '2026-11-01', count: null },
  ]);
  assert.equal(progress.answered, 8, 'alle Antworten in 901, auch aus der Vorwoche; 904 nicht');
  assert.equal(progress.streak, 6, '25. bis 30., der 27. über 904');
  // Am Montag kurz nach Mitternacht: nur der Montag hat einen Wert
  assert.deepEqual(progressAt('week-user', '2026-10-25T23:00:00.000Z').week.map((/** @type {any} */ entry) => entry.count),
    [3, null, null, null, null, null, null]);
  // Am Sonntag davor kurz vor Mitternacht: die Vorwoche
  const sunday = progressAt('week-user', '2026-10-25T22:59:59.999Z');
  assert.equal(sunday.today, '2026-10-25');
  assert.deepEqual(sunday.week.map((/** @type {any} */ entry) => [entry.day, entry.count]), [
    ['2026-10-19', 0], ['2026-10-20', 0], ['2026-10-21', 0], ['2026-10-22', 0], ['2026-10-23', 0], ['2026-10-24', 0], ['2026-10-25', 1],
  ]);
});

test('Woche und Tage in Folge über die Umstellung auf Sommerzeit (29.3.2026, 23 Stunden)', () => {
  insertUser('spring-user');
  insertAnswers('spring-user', '901', [
    { at: '2026-03-22T22:59:59.000Z' }, // So 22.3., 23:59:59 MEZ: Vorwoche
    { at: '2026-03-22T23:00:00.000Z' }, // Mo 23.3., 00:00 MEZ
    { at: '2026-03-28T22:59:59.000Z' }, // Sa 28.3., 23:59:59 MEZ
    { at: '2026-03-28T23:00:00.000Z' }, // So 29.3., 00:00 MEZ
    { at: '2026-03-29T00:59:59.000Z' }, // So 29.3., 01:59:59 MEZ
    { at: '2026-03-29T01:00:00.000Z' }, // So 29.3., 03:00 MESZ
    { at: '2026-03-29T21:59:59.000Z' }, // So 29.3., 23:59:59 MESZ
    { at: '2026-03-29T22:00:00.000Z' }, // Mo 30.3., 00:00 MESZ
  ]);
  const sunday = progressAt('spring-user', '2026-03-29T21:59:59.999Z');
  assert.equal(sunday.today, '2026-03-29');
  assert.deepEqual(sunday.week, [
    { day: '2026-03-23', count: 1 }, { day: '2026-03-24', count: 0 }, { day: '2026-03-25', count: 0 },
    { day: '2026-03-26', count: 0 }, { day: '2026-03-27', count: 0 }, { day: '2026-03-28', count: 1 },
    { day: '2026-03-29', count: 4 },
  ]);
  assert.equal(sunday.streak, 2, '28. und 29.');
  const monday = progressAt('spring-user', '2026-03-30T06:00:00.000Z');
  assert.equal(monday.today, '2026-03-30');
  assert.deepEqual(monday.week.map((/** @type {any} */ entry) => [entry.day, entry.count]), [
    ['2026-03-30', 1], ['2026-03-31', null], ['2026-04-01', null], ['2026-04-02', null], ['2026-04-03', null], ['2026-04-04', null], ['2026-04-05', null],
  ]);
  assert.equal(monday.streak, 3, '28., 29. und 30.');
});

test('Woche und Tage in Folge über die Umstellung auf Winterzeit (25.10.2026, 25 Stunden)', () => {
  insertUser('autumn-user');
  insertAnswers('autumn-user', '901', [
    { at: '2026-10-24T21:59:59.000Z' }, // Sa 24.10., 23:59:59 MESZ
    { at: '2026-10-24T22:00:00.000Z' }, // So 25.10., 00:00 MESZ
    { at: '2026-10-25T00:30:00.000Z' }, // So 25.10., 02:30 MESZ (das erste Mal)
    { at: '2026-10-25T01:30:00.000Z' }, // So 25.10., 02:30 MEZ (das zweite Mal)
    { at: '2026-10-25T22:59:59.000Z' }, // So 25.10., 23:59:59 MEZ
    { at: '2026-10-25T23:00:00.000Z' }, // Mo 26.10., 00:00 MEZ
  ]);
  const sunday = progressAt('autumn-user', '2026-10-25T22:59:59.999Z');
  assert.equal(sunday.today, '2026-10-25');
  assert.deepEqual(sunday.week.map((/** @type {any} */ entry) => [entry.day, entry.count]), [
    ['2026-10-19', 0], ['2026-10-20', 0], ['2026-10-21', 0], ['2026-10-22', 0], ['2026-10-23', 0], ['2026-10-24', 1], ['2026-10-25', 4],
  ]);
  assert.equal(sunday.streak, 2);
  const monday = progressAt('autumn-user', '2026-10-26T06:00:00.000Z');
  assert.deepEqual(monday.week.map((/** @type {any} */ entry) => [entry.day, entry.count]), [
    ['2026-10-26', 1], ['2026-10-27', null], ['2026-10-28', null], ['2026-10-29', null], ['2026-10-30', null], ['2026-10-31', null], ['2026-11-01', null],
  ]);
  assert.equal(monday.streak, 3, '24., 25. und 26.');
});

test('Test readiness mit fester Uhr: die letzten 20 nach Zeit, Prüfungsdatum gegen den Zürcher Tag', () => {
  insertUser('ready-user');
  // 20 Antworten am 10.10., stündlich; falsch sind Nummer 0, 1, 7, 12 und 18 → 15 richtige.
  // Fragen abwechselnd aus Ziel 1 (1, 4, 7, 10) und Ziel 2 (2, 5, 8, 11)
  const cycle = [1, 4, 7, 10, 2, 5, 8, 11];
  insertAnswers('ready-user', '901', Array.from({ length: 20 }, (_, i) => ({
    at: new Date(Date.UTC(2026, 9, 10, 6 + i)).toISOString(),
    n: cycle[i % cycle.length],
    correct: ![0, 1, 7, 12, 18].includes(i),
  })));
  // Danach eingefügt (höhere IDs), aber älter: zwei richtige Antworten vom 1.9.
  insertAnswers('ready-user', '901', [{ at: '2026-09-01T08:00:00.000Z', n: 1 }, { at: '2026-09-01T09:00:00.000Z', n: 4 }]);
  // Neuer, aber in 904: zählt nicht
  insertAnswers('ready-user', '904', Array.from({ length: 5 }, (_, i) => ({ at: `2026-10-2${i}T08:00:00.000Z`, correct: false })));
  // Stände: Ziel 1 ganz gemeistert, Ziel 2 zur Hälfte → Overall (100 + 50 + 0) / 3 = 50
  const state = server.app.db.prepare(`INSERT INTO question_state (user_id, question_id, stage, familiar_round, misses, updated_at)
    VALUES ('ready-user', ?, ?, NULL, 0, '2026-10-10T20:00:00.000Z')`);
  for (const [n, stage] of [[1, 2], [4, 2], [7, 2], [10, 2], [2, 2], [5, 2], [8, 1], [11, 0]]) state.run(questionId('901', n), stage);

  // 2026-10-29T23:30Z: in Zürich schon der 30.10. (00:30), in UTC noch der 29.
  const now = '2026-10-29T23:30:00.000Z';
  const today = progressAt('ready-user', now, '2026-10-30');
  assert.equal(today.today, '2026-10-30');
  assert.deepEqual(numbers(today), {
    // 17 von 22 richtig: 77.3 → 77
    answered: 22, correct: 17, accuracy: 77, overall: 50, topicsMastered: 1,
    objectives: [row(1, 4, 4, 14, 100, 'mastered'), row(2, 4, 2, 8, 50, 'in_progress'), row(3, 4, 0, 0, 0, 'not_started')],
    test: { date: '2026-10-30', daysLeft: 0 },
    // Die letzten 20 nach Zeit: 15 richtig; 50 × 15 / 20 = 37.5 → 37 (nach ID wären es 17 und 42)
    readiness: { state: 'ready', answered: 22, recentCorrect: 15, percent: 37 },
  });
  const yesterday = progressAt('ready-user', now, '2026-10-29');
  assert.deepEqual(yesterday.test, { date: '2026-10-29', daysLeft: -1 }, 'in Zürich ist der 29. schon gestern');
  assert.deepEqual(yesterday.readiness, { state: 'passed', answered: 22, recentCorrect: null, percent: null });
  assert.deepEqual(progressAt('ready-user', now, '2026-11-02').test, { date: '2026-11-02', daysLeft: 3 });
  // Ein Tag über die Umstellung im März: Kalendertage, keine 24-Stunden-Blöcke
  assert.deepEqual(progressAt('ready-user', '2026-03-28T23:30:00.000Z', '2026-04-01').test, { date: '2026-04-01', daysLeft: 3 });
  const none = progressAt('ready-user', now);
  assert.equal(none.test, null);
  assert.deepEqual(none.readiness, { state: 'no_date', answered: 22, recentCorrect: null, percent: null });
});

test('Test readiness mit fester Uhr: 19 Antworten reichen nicht, auch nicht mit Prüfung heute', () => {
  insertUser('nineteen-user');
  insertAnswers('nineteen-user', '901', Array.from({ length: 19 }, (_, i) => ({ at: new Date(Date.UTC(2026, 9, 29, 6, i)).toISOString() })));
  const progress = progressAt('nineteen-user', '2026-10-29T12:00:00.000Z', '2026-10-29');
  assert.deepEqual(progress.test, { date: '2026-10-29', daysLeft: 0 });
  assert.deepEqual(progress.readiness, { state: 'too_few_answers', answered: 19, recentCorrect: null, percent: null });
  insertAnswers('nineteen-user', '901', [{ at: '2026-10-29T07:00:00.000Z', correct: false }]);
  assert.deepEqual(progressAt('nineteen-user', '2026-10-29T12:00:00.000Z', '2026-10-29').readiness,
    // Overall 0 (nichts gemeistert): 0 × 19 / 20 = 0
    { state: 'ready', answered: 20, recentCorrect: 19, percent: 0 });
});


// ---------------------------------------------------------------------------------------------
// Fragen ändern sich: jedes Szenario mit eigenem Server, damit die anderen Tests die 12 Fragen behalten.
// «added»: unbeantwortet, nach der ersten Antwort im Ziel erstellt, ohne ältere Fassung.
// «revised»: unbeantwortet, mit einer älteren (zurückgezogenen) Fassung, die die Person beantwortet hat.
// Eine Änderung an einer Frage, die die Person nie gesehen hat, zählt bei ihr als keins von beidem.
// ---------------------------------------------------------------------------------------------

/** @typedef {typeof QUESTIONS_901.questions} Questions */

/**
 * Zusätzliche Testfrage im Stil des Fixtures (neuer Schlüssel, keine ältere Fassung).
 * @param {number} n
 * @param {number} objective
 */
const extraQuestion = (n, objective) => ({
  key: `t${n}`,
  objective,
  prompt: `Testfrage ${n}: Welche Option ist richtig?`,
  options: [`Richtige Antwort ${n}`, `Falsche Antwort ${n}a`, `Falsche Antwort ${n}b`, `Falsche Antwort ${n}c`],
  correct: 0,
  explanation: `Erklärung zu Testfrage ${n}.`,
  hint: null,
});

/**
 * Tippfehler in einer falschen Option korrigiert: Für saveQuestions ist das eine neue Frage (die alte
 * Fassung wird zurückgezogen, ihr Schlüssel bekommt «#<id>»).
 * @param {Questions[number]} question
 */
const withFixedTypo = (question) => ({
  ...question,
  options: question.options.map((option, index) => (index === 2 ? `${option} (korrigiert)` : option)),
});

/**
 * Hinweis unter dem Stand eines Handlungsziels, so wie die Oberfläche ihn zeigt (als Text); null ohne Hinweis.
 * @param {any} objective
 */
function noteOf(objective) {
  const markup = renderObjectiveStanding(objective).value;
  const found = /<p class="objective-added">([\s\S]*?)<\/p>/.exec(markup);
  if (!found) return null;
  return found[1].replaceAll('&#39;', "'").replaceAll('&quot;', '"').replaceAll('&lt;', '<').replaceAll('&gt;', '>').replaceAll('&amp;', '&');
}

/**
 * Person hinter einem Session-Cookie.
 * @param {TestServer} own
 * @param {string} cookie
 */
function userIdOf(own, cookie) {
  const pair = cookie.split('; ').find((part) => part.startsWith('better-auth.session_token='));
  const token = decodeURIComponent(pair?.split('=')[1] ?? '').split('.')[0];
  const found = own.app.db.prepare('SELECT "userId" FROM session WHERE token = ?').get(token);
  assert.ok(found, 'Session in der Datenbank');
  return String(found.userId);
}

/**
 * Startet einen eigenen Server mit den 12 Fragen (oder den angegebenen) und räumt danach auf.
 * saveLater speichert einen neuen Fragensatz, als käme er später dazu (eine Sekunde nach jetzt).
 * @param {(own: { server: TestServer, client: Client, saveLater: (questions: Questions) => void }) => Promise<void>} run
 * @param {Questions} [questions]
 */
async function withOwnServer(run, questions = QUESTIONS_901.questions) {
  const own = await startTestServer();
  try {
    const save = (/** @type {Questions} */ list, /** @type {Date} */ now) => saveQuestions(own.app.db, {
      source: 'dev', reviewed: false, keyPrefix: 'test:901-2', data: { ...QUESTIONS_901, questions: list },
    }, now);
    save(questions, new Date());
    await run({ server: own, client: clientFor(() => own), saveLater: (list) => save(list, new Date(Date.now() + 1000)) });
  } finally {
    await own.stop();
  }
}

/**
 * Antwortet über die API auf eine Frage nach der anderen, bis eine Frage kommt, die nicht in skip ist.
 * @param {Client} client
 * @param {string} cookie
 * @param {any} round offene Runde
 * @param {Set<number>} skip
 * @returns {Promise<{ answered: number[], round: any }>} beantwortete Testfragen (alle richtig)
 */
async function answerUntilNew(client, cookie, round, skip) {
  /** @type {number[]} */
  const answered = [];
  let current = round;
  while (current.current) {
    const n = questionNumber(current.current.prompt);
    const res = await client.answer(cookie, current.id, current.current.position, correctChoice(current.current.options));
    assert.equal(res.status, 200, res.text);
    answered.push(n);
    current = res.json.round;
    if (!skip.has(n)) break;
  }
  return { answered, round: current };
}

test('Neue Fragen nach dem Üben: «added» zählt sie, der Anteil sinkt; genau 80 % bleibt gemeistert', () => withOwnServer(async ({ client, saveLater }) => {
  const master = await client.guest();
  const untouched = await client.guest();
  const protocol = new Protocol();
  await playRound(client, master, protocol, () => 'right', { objective: 1 });
  await playRound(client, master, protocol, () => 'right', { objective: 1 });
  let progress = await client.progress(master);
  assert.deepEqual(progress.objectives, [row(1, 4, 4, 8, 100, 'mastered'), row(2, 4, 0, 0, 0, 'not_started'), row(3, 4, 0, 0, 0, 'not_started')]);
  assert.equal(progress.overall, 33);
  assert.equal(noteOf(progress.objectives[0]), null);

  // Eine neue Frage zu Ziel 1: 4 von 5 = genau 80 %, weiterhin gemeistert
  saveLater([...QUESTIONS_901.questions, extraQuestion(13, 1)]);
  progress = await client.progress(master);
  assert.deepEqual(progress.objectives[0], row(1, 5, 4, 8, 80, 'mastered', 1, 0));
  assert.deepEqual(progress.objectives.slice(1), [row(2, 4, 0, 0, 0, 'not_started'), row(3, 4, 0, 0, 0, 'not_started')],
    'ohne Antwort in einem Ziel ist dort nichts «dazugekommen»');
  assert.equal(progress.overall, 26, '80 / 3 = 26.7');
  assert.equal(progress.topicsMastered, 1);
  assert.equal(noteOf(progress.objectives[0]),
    "1 question was added after you started this objective. It's included in the share, so the share is lower until you've mastered it.");
  // Wer Ziel 1 nie geübt hat, sieht dort nichts Dazugekommenes
  assert.deepEqual((await client.progress(untouched)).objectives[0], row(1, 5, 0, 0, 0, 'not_started', 0, 0));

  // Noch eine: 4 von 6 = 66 %, nicht mehr gemeistert
  saveLater([...QUESTIONS_901.questions, extraQuestion(13, 1), extraQuestion(14, 1)]);
  progress = await client.progress(master);
  assert.deepEqual(progress.objectives[0], row(1, 6, 4, 8, 66, 'in_progress', 2, 0));
  assert.equal(progress.overall, 22, '66.7 / 3 = 22.2');
  assert.equal(progress.topicsMastered, 0);

  // Die neuen geübt (die Runde hat nur sie): nichts mehr dazugekommen, noch nicht gemeistert
  await playRound(client, master, protocol, () => 'right', { objective: 1 });
  progress = await client.progress(master);
  assert.deepEqual(progress.objectives[0], row(1, 6, 4, 10, 66, 'in_progress', 0, 0));
  assert.equal(progress.answered, 10);
  assert.equal(noteOf(progress.objectives[0]), null);
}));

test('Tippfehler in den Optionen einer ungemeisterten Frage: «revised» nur, wer die alte Fassung beantwortet hat; «added» bleibt 0', () => withOwnServer(async ({ client, saveLater }) => {
  // Y beantwortet in Ziel 1 eine Frage c; U beantwortet eine andere Frage a (vielleicht auch c); V nichts
  const y = await client.guest();
  const u = await client.guest();
  const v = await client.guest();
  const yRound = (await client.start(y, { module: '901', objective: 1 })).json.round;
  const [c] = (await answerUntilNew(client, y, yRound, new Set())).answered;
  const uRound = (await client.start(u, { module: '901', objective: 1 })).json.round;
  const uAnswered = (await answerUntilNew(client, u, uRound, new Set([c]))).answered;
  const a = /** @type {number} */ (uAnswered.at(-1));
  assert.notEqual(a, c);
  // b: aus Ziel 1, weder von U noch von Y beantwortet
  const b = [1, 4, 7, 10].find((n) => n !== a && n !== c);
  assert.ok(b);
  let progress = await client.progress(u);
  assert.deepEqual(progress.objectives[0], row(1, 4, 0, uAnswered.length, 0, 'in_progress'));

  // Tippfehler in a und b korrigiert (neue Fassungen, später erstellt als alle ersten Antworten)
  saveLater(QUESTIONS_901.questions.map((question) => (question.key === `t${a}` || question.key === `t${b}` ? withFixedTypo(question) : question)));
  progress = await client.progress(u);
  assert.deepEqual(progress.objectives[0], row(1, 4, 0, uAnswered.length, 0, 'in_progress', 0, 1),
    'U kannte a: geändert; b hat U nie gesehen: weder neu noch geändert');
  assert.equal(noteOf(progress.objectives[0]), "1 question was changed after you'd answered it. A changed question starts again as new.",
    'der Hinweis erscheint auch ohne gemeisterte Fragen');
  const yProgress = await client.progress(y);
  assert.deepEqual(yProgress.objectives[0], row(1, 4, 0, 1, 0, 'in_progress', 0, 0),
    'Y hat a und b nie gesehen: ihre Änderung zählt bei Y weder als neu noch als geändert');
  assert.equal(noteOf(yProgress.objectives[0]), null);
  assert.deepEqual((await client.progress(v)).objectives[0], row(1, 4, 0, 0, 0, 'not_started', 0, 0));
}));

test('Alle gemeisterten Fragen eines Ziels geändert: «revised» zählt sie, der Anteil fällt, der Hinweis erklärt es', () => withOwnServer(async ({ client, saveLater }) => {
  const cookie = await client.guest();
  const protocol = new Protocol();
  await playRound(client, cookie, protocol, () => 'right', { objective: 1 });
  await playRound(client, cookie, protocol, () => 'right', { objective: 1 });
  let progress = await client.progress(cookie);
  assert.deepEqual(progress.objectives[0], row(1, 4, 4, 8, 100, 'mastered'));
  assert.deepEqual([progress.overall, progress.topicsMastered], [33, 1]);

  // Optionen aller vier Fragen von Ziel 1 geändert: vier neue Fassungen auf Stufe «neu»
  saveLater(QUESTIONS_901.questions.map((question) => (question.objective === 1 ? withFixedTypo(question) : question)));
  progress = await client.progress(cookie);
  assert.deepEqual(progress.objectives[0], row(1, 4, 0, 8, 0, 'in_progress', 0, 4));
  assert.deepEqual([progress.overall, progress.topicsMastered], [0, 0]);
  assert.equal(noteOf(progress.objectives[0]), "4 questions were changed after you'd answered them. A changed question starts again as new.",
    'nur der Hinweis zu geänderten Fragen, keiner zu neuen');

  // Die neuen Fassungen geübt: nichts mehr «geändert», sie sind jetzt vertraut
  await playRound(client, cookie, new Protocol(), () => 'right', { objective: 1 });
  progress = await client.progress(cookie);
  assert.deepEqual(progress.objectives[0], row(1, 4, 0, 12, 0, 'in_progress', 0, 0));
  assert.equal(noteOf(progress.objectives[0]), null);
}));

test('Acht neue Fragen bei Anteil 0, danach zwei gemeistert: added 8, der Hinweis behauptet keinen Rückgang', () => withOwnServer(async ({ server: own, client, saveLater }) => {
  const cookie = await client.guest();
  const protocol = new Protocol();
  // Ziel 3: die ersten zwei richtig (vertraut), die letzten zwei falsch (ohne Wiederholung, so spät in der Runde)
  /** @type {number[]} */
  const familiar = [];
  await playRound(client, cookie, protocol, (n, isRetry, position) => {
    if (position < 2) familiar.push(n);
    return position < 2 ? 'right' : 'wrong';
  }, { objective: 3 });
  assert.equal(familiar.length, 2);
  let progress = await client.progress(cookie);
  assert.deepEqual(progress.objectives[2], row(3, 4, 0, 4, 0, 'in_progress'));

  // 8 neue Fragen zu Ziel 3, solange der Anteil 0 ist: nichts zu erklären
  saveLater([...QUESTIONS_901.questions, ...Array.from({ length: 8 }, (_, i) => extraQuestion(13 + i, 3))]);
  progress = await client.progress(cookie);
  assert.deepEqual(progress.objectives[2], row(3, 12, 0, 4, 0, 'in_progress', 8, 0));
  assert.equal(noteOf(progress.objectives[2]), null, 'bei 0 gemeisterten senken neue Fragen nichts');

  // Runde nur mit den zwei vertrauten Fragen (feste Auswahl in der Datenbank, beantwortet über die API)
  const userId = userIdOf(own, cookie);
  const roundId = randomUUID().replaceAll('-', '').slice(0, 22);
  own.app.db.prepare(`INSERT INTO practice_round (id, user_id, module_number, module_version, objective_number, created_at)
    VALUES (?, ?, '901', 2, 3, ?)`).run(roundId, userId, new Date().toISOString());
  familiar.forEach((n, position) => {
    const id = Number(own.app.db.prepare('SELECT id FROM question WHERE source_key = ?').get(`test:901-2:t${n}`)?.id);
    own.app.db.prepare(`INSERT INTO round_item (round_id, position, question_id, is_retry, option_order) VALUES (?, ?, ?, 0, '[0,1,2,3]')`)
      .run(roundId, position, id);
  });
  for (const position of [0, 1]) {
    const res = await client.answer(cookie, roundId, position, 0);
    assert.equal(res.status, 200, res.text);
    assert.deepEqual([res.json.result.correct, res.json.result.stageAfter], [true, 2]);
  }

  // 2 von 12 gemeistert: 16 %; die 8 neuen sind weiter unbeantwortet
  progress = await client.progress(cookie);
  assert.deepEqual(progress.objectives[2], row(3, 12, 2, 6, 16, 'in_progress', 8, 0));
  assert.equal(progress.overall, 5, '16.7 / 3 = 5.6');
  const note = noteOf(progress.objectives[2]);
  assert.equal(note,
    "8 questions were added after you started this objective. They're included in the share, so the share is lower until you've mastered them.");
  assert.doesNotMatch(String(note), /went down|dropped|decreased|fell/, 'kein Rückgang behauptet: der Anteil war nie höher');
}));

test('Zurückgezogene Fragen: Antworten darauf zählen weiter (in_progress statt not_started); ein Ziel ohne aktive Fragen heisst no_questions', () => withOwnServer(async ({ client, saveLater }) => {
  const cookie = await client.guest();
  const started = await client.start(cookie, { module: '901', objective: 2 });
  assert.equal(started.status, 201, started.text);
  const { round } = started.json;
  const n = questionNumber(round.current.prompt);
  assert.equal((await client.answer(cookie, round.id, 0, correctChoice(round.current.options))).status, 200);

  // Andere Optionen: die beantwortete Fassung wird zurückgezogen, die neue beginnt als «geändert»
  const changed = QUESTIONS_901.questions.map((question) => (question.key === `t${n}` ? withFixedTypo(question) : question));
  saveLater(changed);
  let progress = await client.progress(cookie);
  assert.deepEqual(progress.objectives[1], row(2, 4, 0, 1, 0, 'in_progress', 0, 1),
    'die einzige Antwort galt einer zurückgezogenen Fassung: trotzdem begonnen');
  assert.deepEqual([progress.answered, progress.correct, progress.accuracy], [1, 1, 100]);

  // Eine Antwort in Ziel 3 («I don't know»), dann alle Fragen von Ziel 3 zurückziehen
  const third = (await client.start(cookie, { module: '901', objective: 3 })).json.round;
  assert.equal((await client.answer(cookie, third.id, 0, null)).status, 200);
  saveLater(changed.filter((question) => question.objective !== 3));
  progress = await client.progress(cookie);
  assert.deepEqual(progress.objectives, [
    row(1, 4, 0, 0, 0, 'not_started'), row(2, 4, 0, 1, 0, 'in_progress', 0, 1), row(3, 0, 0, 1, 0, 'no_questions'),
  ]);
  assert.deepEqual([progress.answered, progress.correct, progress.accuracy, progress.overall], [2, 1, 50, 0]);
  assert.equal(noteOf(progress.objectives[2]), null, 'ohne Fragen nur der Zustand');
}));

test('Geänderte Frage in ein anderes Ziel verschoben: dort «revised», denn die Person hat die alte Fassung beantwortet', () => withOwnServer(async ({ client, saveLater }) => {
  const cookie = await client.guest();
  const round = (await client.start(cookie, { module: '901', objective: 1 })).json.round;
  const n = questionNumber(round.current.prompt);
  assert.equal((await client.answer(cookie, round.id, 0, correctChoice(round.current.options))).status, 200);

  // Optionen geändert und Ziel 1 → 2: neue Fassung in Ziel 2, die alte (beantwortete) ist zurückgezogen
  saveLater(QUESTIONS_901.questions.map((question) => (question.key === `t${n}` ? { ...withFixedTypo(question), objective: 2 } : question)));
  const progress = await client.progress(cookie);
  assert.deepEqual(progress.objectives[0], row(1, 3, 0, 1, 0, 'in_progress'));
  // revised = aktive, unbeantwortete Fragen mit einer älteren Fassung, die die Person beantwortet hat
  assert.equal(progress.objectives[1].revised, 1, 'die neue Fassung in Ziel 2 ist eine geänderte Frage, die die Person kannte');
  assert.equal(progress.objectives[1].added, 0);
}));

test('Handlungsziel ohne Fragen zählt im Overall progress mit 0 (eigener Server, Fragen nur zu Ziel 1 und 2)', () => withOwnServer(async ({ client }) => {
  const cookie = await client.guest();
  const protocol = new Protocol();
  // 8 Fragen: zweimal alles richtig → alle gemeistert
  await playRound(client, cookie, protocol, () => 'right');
  await playRound(client, cookie, protocol, () => 'right');
  const progress = await client.progress(cookie);
  assert.deepEqual(progress.objectives, [
    row(1, 4, 4, 8, 100, 'mastered'), row(2, 4, 4, 8, 100, 'mastered'), row(3, 0, 0, 0, 0, 'no_questions'),
  ]);
  assert.equal(progress.overall, 66, '(100 + 100 + 0) / 3 = 66.7 → 66, nicht 100');
  assert.equal(progress.topicsMastered, 2);
  assert.deepEqual([progress.answered, progress.correct, progress.accuracy], [16, 16, 100]);
}, QUESTIONS_901.questions.filter((question) => question.objective !== 3)));
