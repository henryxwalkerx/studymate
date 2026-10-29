// Lern-Engine: zuerst die Charakterisierung gegen Lernfluss (dieselbe Auswahl bei gleichem
// Zufall, gelesen aus dem eingefrorenen Lernfluss-Code), dann die geänderten Regeln aus F10.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import vm from 'node:vm';
import { LERNFLUSS_DIR } from '../server/protect-lernfluss.js';
import {
  FAMILIAR_SHARE, RETRY_GAP, REVIEW_AFTER_MS, REVIEW_SLOTS, ROUND_SIZE, SESSION_WINDOW_MS, STAGE_FAMILIAR, STAGE_MASTERED,
  STAGE_NEW, nextStage, pickReviewQuestions, pickRoundQuestions, repeatsLater, shuffle, solutionJustSeen,
} from '../shared/practice-engine.js';

/**
 * Zufall mit Startwert (mulberry32): Lernfluss und StudyMate bekommen dieselbe Zahlenfolge.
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

/**
 * Schneidet eine Funktion auf oberster Ebene aus einer Quelldatei (bis zur ersten Zeile «}»).
 * @param {string} source
 * @param {string} start z. B. «function pickRoundCards(»
 */
function topLevelFunction(source, start) {
  const begin = source.indexOf(start);
  assert.ok(begin >= 0, `${start} nicht gefunden`);
  const end = source.indexOf('\n}\n', begin);
  return source.slice(begin, end + 2);
}

/**
 * pickRoundCards aus Lernfluss (public/js/views/learn.js) samt shuffle (core.js) in einer Sandbox,
 * deren Math.random von aussen kommt. Gelesen wird nur Code, nie data/.
 */
function lernflussPicker() {
  const learn = fs.readFileSync(path.join(LERNFLUSS_DIR, 'public', 'js', 'views', 'learn.js'), 'utf8');
  const core = fs.readFileSync(path.join(LERNFLUSS_DIR, 'public', 'js', 'core.js'), 'utf8');
  const share = /^const FAMILIAR_SHARE = .*$/m.exec(learn)?.[0];
  assert.ok(share, 'FAMILIAR_SHARE nicht gefunden');
  const code = [share, topLevelFunction(core, 'function shuffle('), topLevelFunction(learn, 'function pickRoundCards('), 'pickRoundCards'].join('\n');
  /** @type {() => number} */
  let random = Math.random;
  const sandboxMath = Object.create(Math);
  sandboxMath.random = () => random();
  const pickRoundCards = vm.runInNewContext(code, { Math: sandboxMath });
  /**
   * @param {Array<{ id: number }>} cards
   * @param {(card: { id: number }) => number} stageFor
   * @param {Map<number, number>} misses
   * @param {number} size
   * @param {() => number} rng
   * @returns {Array<{ id: number }>}
   */
  return (cards, stageFor, misses, size, rng) => {
    random = rng;
    return pickRoundCards(cards, stageFor, misses, size);
  };
}

test('Charakterisierung: Rundenauswahl wie Lernfluss (300 Fälle, gleicher Zufall → gleiche Runde)', () => {
  const lernflussPick = lernflussPicker();
  const meta = seeded(2026);
  for (let scenario = 0; scenario < 300; scenario++) {
    const count = Math.floor(meta() * 31);
    const cards = Array.from({ length: count }, (_, id) => ({ id, stage: Math.floor(meta() * 3), misses: Math.floor(meta() * 4) }));
    const size = [5, 7, 10, 15, 20][Math.floor(meta() * 5)];
    const misses = new Map(cards.filter((card) => card.misses > 0).map((card) => [card.id, card.misses]));
    const seed = Math.floor(meta() * 2 ** 31);
    // Array.from: Das Ergebnis stammt aus der Sandbox (anderes Array-Prototyp-Objekt)
    const expected = Array.from(lernflussPick(cards, (card) => /** @type {any} */ (card).stage, misses, size, seeded(seed)), (card) => card.id);
    const actual = pickRoundQuestions(cards, {
      stageOf: (card) => card.stage, missesOf: (card) => misses.get(card.id) || 0, size, random: seeded(seed),
    }).map((card) => card.id);
    assert.deepEqual(actual, expected, `Fall ${scenario}: ${count} Fragen, Runde ${size}`);
  }
});

test('Charakterisierung: shuffle wie Lernfluss, Konstanten wie dort (60 %, Abstand 2)', () => {
  const learn = fs.readFileSync(path.join(LERNFLUSS_DIR, 'public', 'js', 'views', 'learn.js'), 'utf8');
  assert.match(learn, new RegExp(`^const FAMILIAR_SHARE = ${FAMILIAR_SHARE};`, 'm'));
  assert.match(learn, new RegExp(`^const RETRY_GAP = ${RETRY_GAP};`, 'm'));
  assert.deepEqual(shuffle([1, 2, 3, 4, 5], seeded(7)), shuffle([1, 2, 3, 4, 5], seeded(7)));
  assert.deepEqual([...shuffle([1, 2, 3, 4, 5], seeded(7))].sort(), [1, 2, 3, 4, 5]);
});

test('Runde: höchstens 60 % vertraute, Rest neue, auffüllen mit vertrauten, gemeisterte nie', () => {
  /** @param {number} familiar @param {number} fresh @param {number} mastered */
  const pool = (familiar, fresh, mastered) => [
    ...Array.from({ length: familiar }, (_, i) => ({ id: `f${i}`, stage: STAGE_FAMILIAR })),
    ...Array.from({ length: fresh }, (_, i) => ({ id: `n${i}`, stage: STAGE_NEW })),
    ...Array.from({ length: mastered }, (_, i) => ({ id: `m${i}`, stage: STAGE_MASTERED })),
  ];
  /** @param {Array<{ id: string, stage: number }>} questions */
  const pick = (questions) => pickRoundQuestions(questions, { stageOf: (q) => q.stage, missesOf: () => 0, random: seeded(1) });
  /** @param {Array<{ id: string }>} round @param {string} prefix */
  const countOf = (round, prefix) => round.filter((q) => q.id.startsWith(prefix)).length;

  let round = pick(pool(20, 20, 5));
  assert.equal(round.length, ROUND_SIZE);
  assert.equal(countOf(round, 'f'), Math.ceil(ROUND_SIZE * FAMILIAR_SHARE));
  assert.equal(countOf(round, 'n'), ROUND_SIZE - Math.ceil(ROUND_SIZE * FAMILIAR_SHARE));
  assert.equal(countOf(round, 'm'), 0);

  round = pick(pool(20, 2, 0));
  assert.deepEqual([countOf(round, 'f'), countOf(round, 'n')], [8, 2], 'zu wenig neue: mit vertrauten auffüllen');
  round = pick(pool(1, 30, 0));
  assert.deepEqual([countOf(round, 'f'), countOf(round, 'n')], [1, 9]);
  assert.deepEqual(pick(pool(0, 0, 12)), [], 'alles gemeistert: keine Runde');
  assert.equal(pick(pool(2, 1, 9)).length, 3, 'kleine Menge: so viele, wie es gibt');
});

test('Runde: oft falsch beantwortete vertraute Fragen zuerst', () => {
  const questions = Array.from({ length: 12 }, (_, i) => ({ id: i, stage: STAGE_FAMILIAR, misses: i >= 6 ? 3 : 0 }));
  const round = pickRoundQuestions(questions, { stageOf: (q) => q.stage, missesOf: (q) => q.misses, random: seeded(3) });
  const hard = round.filter((q) => q.misses > 0).length;
  assert.equal(hard, 6, 'alle 6 schwierigen sind unter den 6 vertrauten Plätzen (ceil(60 % von 10))');
});

test('Wiederholung am Rundenende: einmal, nur mit mindestens zwei folgenden Fragen', () => {
  assert.equal(repeatsLater({ isRetry: false, remainingAfter: 2 }), true);
  assert.equal(repeatsLater({ isRetry: false, remainingAfter: 1 }), false, 'sonst käme sie gleich danach');
  assert.equal(repeatsLater({ isRetry: false, remainingAfter: 0 }), false);
  assert.equal(repeatsLater({ isRetry: true, remainingAfter: 5 }), false, 'eine Wiederholung kommt nicht nochmals');
});

test('Aufstiegssperre: letzte Antwort falsch, in dieser Sitzung und weniger als zwei Antworten seither', () => {
  assert.equal(solutionJustSeen({ lastWasWrong: true, answersSince: 0 }), true);
  assert.equal(solutionJustSeen({ lastWasWrong: true, answersSince: 1 }), true);
  assert.equal(solutionJustSeen({ lastWasWrong: true, answersSince: 2 }), false);
  assert.equal(solutionJustSeen({ lastWasWrong: false, answersSince: 0 }), false);
  assert.equal(solutionJustSeen({ lastWasWrong: true, answersSince: 0, inSession: false }), false, 'Fehler von gestern sperrt nicht');
  assert.equal(SESSION_WINDOW_MS, 12 * 60 * 60_000);
});

test('F10: Stufen – richtig steigt, «gemeistert» erst nach einer beendeten früheren Runde, falsch stuft zurück', () => {
  const answer = { correct: true, isRetry: false, justSeen: false, round: 'r1', familiarRoundDone: false };
  const familiar = nextStage({ stage: STAGE_NEW, familiarRound: null }, answer);
  assert.deepEqual(familiar, { stage: STAGE_FAMILIAR, familiarRound: 'r1' });
  assert.deepEqual(nextStage(familiar, answer), familiar, 'dieselbe Runde: noch nicht gemeistert');
  const mastered = nextStage(familiar, { ...answer, round: 'r2', familiarRoundDone: true });
  assert.deepEqual(mastered, { stage: STAGE_MASTERED, familiarRound: 'r1' });
  assert.deepEqual(nextStage(mastered, { ...answer, round: 'r3' }), mastered, 'gemeistert bleibt gemeistert');

  const wrong = { ...answer, correct: false, round: 'r4' };
  const demoted = nextStage(mastered, wrong);
  assert.deepEqual(demoted, { stage: STAGE_FAMILIAR, familiarRound: 'r4' }, 'zurück auf vertraut, ab dieser Runde');
  assert.deepEqual(nextStage(demoted, { ...answer, round: 'r4' }), demoted, 'in derselben Runde kein neuer Aufstieg');
  assert.deepEqual(nextStage(demoted, wrong), { stage: STAGE_NEW, familiarRound: null });
  assert.deepEqual(nextStage({ stage: STAGE_NEW, familiarRound: null }, wrong), { stage: STAGE_NEW, familiarRound: null }, 'nie unter 0');
});

test('F10: Runde abgebrochen statt beendet – kein «gemeistert», die Zählung beginnt mit der jetzigen Runde neu', () => {
  const familiar = { stage: STAGE_FAMILIAR, familiarRound: 'abgebrochen' };
  const restarted = nextStage(familiar, { correct: true, isRetry: false, justSeen: false, round: 'r2', familiarRoundDone: false });
  assert.deepEqual(restarted, { stage: STAGE_FAMILIAR, familiarRound: 'r2' });
  assert.deepEqual(nextStage(restarted, { correct: true, isRetry: false, justSeen: false, round: 'r3', familiarRoundDone: true }),
    { stage: STAGE_MASTERED, familiarRound: 'r2' });
});

test('F10: Wiederholung und eben gesehene Lösung zählen nicht für den Aufstieg', () => {
  const state = { stage: STAGE_NEW, familiarRound: null };
  const base = { round: 'r1', familiarRoundDone: false };
  assert.deepEqual(nextStage(state, { ...base, correct: true, isRetry: true, justSeen: false }), state);
  assert.deepEqual(nextStage(state, { ...base, correct: true, isRetry: false, justSeen: true }), state);
  // Falsch zählt aber auch bei einer Wiederholung
  assert.deepEqual(nextStage({ stage: STAGE_FAMILIAR, familiarRound: 'r0' }, { ...base, correct: false, isRetry: true, justSeen: false }),
    { stage: STAGE_NEW, familiarRound: null });
});

test('Auffrischung: fällig nach 7 Tagen ohne Antwort, älteste zuerst; höchstens 2, solange es Neues gibt', () => {
  const now = new Date('2026-11-20T12:00:00.000Z');
  const day = 24 * 60 * 60_000;
  const ago = (/** @type {number} */ days) => new Date(now.getTime() - days * day).toISOString();
  const mastered = [
    { id: 'a', last: ago(8) }, { id: 'b', last: ago(30) }, { id: 'c', last: ago(6.9) }, { id: 'd', last: ago(7) }, { id: 'e', last: ago(10) },
  ];
  const pick = (/** @type {boolean} */ othersLeft) => pickReviewQuestions(mastered, { lastAnsweredOf: (q) => q.last, othersLeft, now })
    .map((q) => q.id);
  assert.deepEqual(pick(true), ['b', 'e'], 'Neues übrig: höchstens 2, die ältesten');
  assert.deepEqual(pick(false), ['b', 'e', 'a', 'd'], 'alles gemeistert: alle fälligen (genau 7 Tage zählt), 6,9 Tage noch nicht');
  assert.equal(REVIEW_SLOTS, 2);
  assert.equal(REVIEW_AFTER_MS, 7 * day);
  const many = Array.from({ length: 15 }, (_, i) => ({ id: i, last: ago(20 + i) }));
  assert.equal(pickReviewQuestions(many, { lastAnsweredOf: (q) => q.last, othersLeft: false, now }).length, ROUND_SIZE);
});
