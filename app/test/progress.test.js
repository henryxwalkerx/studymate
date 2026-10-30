// Fortschritt nach F10 als reine Funktionen mit fester Uhr: Zürcher Tagesgrenzen in Winter- und
// Sommerzeit, die Zeitumstellungen 2026, Tage in Folge, Woche, Stand pro Handlungsziel, Overall
// progress und Test readiness. Erwartete Werte stehen von Hand im Test oder werden unabhängig
// (ganzzahlig, mit eigener Zeitzonenregel) nachgerechnet, nie mit den geprüften Funktionen.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import {
  MASTERED_PERCENT, READINESS_ANSWERS, addDays, daysBetween, objectiveStanding, overallPercent, percentDown, readiness,
  streakDays, weekOf, zurichDay,
} from '../shared/progress.js';

/** @param {string} iso */
const dayOf = (iso) => zurichDay(new Date(iso));

/**
 * Tag plus n Tage, unabhängig von addDays gerechnet (Date.UTC normalisiert Überläufe).
 * @param {string} day
 * @param {number} n
 */
function plainAddDays(day, n) {
  const [year, month, date] = day.split('-').map(Number);
  return new Date(Date.UTC(year, month - 1, date + n)).toISOString().slice(0, 10);
}

/**
 * Overall progress exakt mit ganzen Zahlen (BigInt): floor(Σ 100·m/q / n), Ziele ohne Fragen mit 0.
 * @param {Array<{ questions: number, mastered: number }>} objectives
 */
function exactOverall(objectives) {
  if (objectives.length === 0) return 0;
  /** @type {(a: bigint, b: bigint) => bigint} */
  const gcd = (a, b) => (b === 0n ? a : gcd(b, a % b));
  let lcm = 1n;
  for (const { questions } of objectives) if (questions > 0) lcm = (lcm * BigInt(questions)) / gcd(lcm, BigInt(questions));
  let sum = 0n;
  for (const { questions, mastered } of objectives) if (questions > 0) sum += BigInt(mastered) * 100n * (lcm / BigInt(questions));
  return Number(sum / (BigInt(objectives.length) * lcm));
}

test('Konstanten: gemeistert ab 80 %, Test readiness mit 20 Antworten', () => {
  assert.equal(MASTERED_PERCENT, 80);
  assert.equal(READINESS_ANSWERS, 20);
});

test('zurichDay: Mitternacht in der Winterzeit (UTC+1), auch über Monats- und Jahreswechsel', () => {
  assert.equal(dayOf('2026-10-29T22:59:59.999Z'), '2026-10-29');
  assert.equal(dayOf('2026-10-29T23:00:00.000Z'), '2026-10-30');
  assert.equal(dayOf('2026-10-30T22:59:59Z'), '2026-10-30');
  assert.equal(dayOf('2026-10-30T23:00:00Z'), '2026-10-31');
  assert.equal(dayOf('2026-10-31T23:00:00Z'), '2026-11-01');
  assert.equal(dayOf('2025-12-31T22:59:59Z'), '2025-12-31');
  assert.equal(dayOf('2025-12-31T23:00:00Z'), '2026-01-01');
  assert.equal(dayOf('2026-02-28T23:00:00Z'), '2026-03-01');
});

test('zurichDay: Mitternacht in der Sommerzeit (UTC+2)', () => {
  assert.equal(dayOf('2026-07-15T21:59:59.999Z'), '2026-07-15');
  assert.equal(dayOf('2026-07-15T22:00:00.000Z'), '2026-07-16');
  assert.equal(dayOf('2026-06-30T21:59:59Z'), '2026-06-30');
  assert.equal(dayOf('2026-06-30T22:00:00Z'), '2026-07-01');
  // 23 Uhr UTC ist im Sommer schon der nächste Tag
  assert.equal(dayOf('2026-07-15T23:00:00Z'), '2026-07-16');
});

test('zurichDay: Umstellung auf Sommerzeit am 29.3.2026 (Tag mit 23 Stunden)', () => {
  assert.equal(dayOf('2026-03-28T22:59:59Z'), '2026-03-28', '23:59:59 MEZ');
  assert.equal(dayOf('2026-03-28T23:00:00Z'), '2026-03-29', '00:00 MEZ');
  assert.equal(dayOf('2026-03-29T00:59:59Z'), '2026-03-29', '01:59:59 MEZ, kurz vor der Umstellung');
  assert.equal(dayOf('2026-03-29T01:00:00Z'), '2026-03-29', '03:00 MESZ, gleich nach der Umstellung');
  assert.equal(dayOf('2026-03-29T21:59:59Z'), '2026-03-29', '23:59:59 MESZ');
  assert.equal(dayOf('2026-03-29T22:00:00Z'), '2026-03-30', '00:00 MESZ');
});

test('zurichDay: Umstellung auf Winterzeit am 25.10.2026 (Tag mit 25 Stunden)', () => {
  assert.equal(dayOf('2026-10-24T21:59:59Z'), '2026-10-24', '23:59:59 MESZ');
  assert.equal(dayOf('2026-10-24T22:00:00Z'), '2026-10-25', '00:00 MESZ');
  assert.equal(dayOf('2026-10-25T00:30:00Z'), '2026-10-25', '02:30 MESZ, das erste Mal');
  assert.equal(dayOf('2026-10-25T01:30:00Z'), '2026-10-25', '02:30 MEZ, das zweite Mal');
  assert.equal(dayOf('2026-10-25T22:59:59Z'), '2026-10-25', '23:59:59 MEZ');
  assert.equal(dayOf('2026-10-25T23:00:00Z'), '2026-10-26', '00:00 MEZ');
});

test('zurichDay: jede Stunde von 2026 – kein Tag verschoben oder doppelt, 23 und 25 Stunden an den Umstellungstagen', () => {
  const HOUR = 60 * 60_000;
  const summerFrom = Date.UTC(2026, 2, 29, 1);
  const summerUntil = Date.UTC(2026, 9, 25, 1);
  /** @type {Map<string, number>} */
  const hoursPerDay = new Map();
  for (let t = Date.UTC(2025, 11, 31, 23); t < Date.UTC(2026, 11, 31, 23); t += HOUR) {
    // Eigene Regel: MESZ (UTC+2) vom letzten Sonntag im März bis zum letzten im Oktober, je 01:00 UTC
    const offset = t >= summerFrom && t < summerUntil ? 2 : 1;
    const expected = new Date(t + offset * HOUR).toISOString().slice(0, 10);
    assert.equal(zurichDay(new Date(t)), expected, new Date(t).toISOString());
    assert.equal(zurichDay(new Date(t + HOUR - 1)), expected, new Date(t + HOUR - 1).toISOString());
    hoursPerDay.set(expected, (hoursPerDay.get(expected) ?? 0) + 1);
  }
  const days = [...hoursPerDay.keys()];
  assert.equal(days.length, 365);
  assert.equal(days[0], '2026-01-01');
  assert.equal(days.at(-1), '2026-12-31');
  days.forEach((day, index) => {
    if (index > 0) assert.equal(day, plainAddDays(days[index - 1], 1), 'Tage folgen lückenlos');
    const hours = day === '2026-03-29' ? 23 : day === '2026-10-25' ? 25 : 24;
    assert.equal(hoursPerDay.get(day), hours, day);
  });
});

test('addDays und daysBetween: Kalendertage, auch über die Zeitumstellungen und den Jahreswechsel', () => {
  assert.equal(addDays('2026-03-28', 1), '2026-03-29');
  assert.equal(addDays('2026-03-29', 1), '2026-03-30');
  assert.equal(addDays('2026-03-28', 2), '2026-03-30');
  assert.equal(addDays('2026-03-30', -2), '2026-03-28');
  assert.equal(addDays('2026-10-24', 1), '2026-10-25');
  assert.equal(addDays('2026-10-25', 1), '2026-10-26');
  assert.equal(addDays('2026-10-26', -2), '2026-10-24');
  assert.equal(addDays('2026-10-30', 0), '2026-10-30');
  assert.equal(addDays('2026-12-31', 1), '2027-01-01');
  assert.equal(addDays('2027-01-01', -1), '2026-12-31');
  assert.equal(addDays('2026-02-28', 1), '2026-03-01');
  assert.equal(addDays('2028-02-28', 1), '2028-02-29', 'Schaltjahr');
  assert.equal(addDays('2026-10-30', 366), '2027-10-31');

  assert.equal(daysBetween('2026-10-30', '2026-10-30'), 0);
  assert.equal(daysBetween('2026-03-28', '2026-03-30'), 2);
  assert.equal(daysBetween('2026-10-24', '2026-10-26'), 2);
  assert.equal(daysBetween('2026-10-26', '2026-10-24'), -2);
  assert.equal(daysBetween('2026-10-30', '2026-09-30'), -30);
  assert.equal(daysBetween('2026-12-31', '2027-01-01'), 1);
  assert.equal(daysBetween('2026-01-01', '2027-01-01'), 365);
  assert.equal(daysBetween('2028-01-01', '2029-01-01'), 366);

  // Jeder Tag des Jahres: genau ein Tag weiter, ohne Lücke und ohne Doppel
  let day = '2026-01-01';
  for (let i = 0; i < 365; i++) {
    const next = addDays(day, 1);
    assert.equal(next, plainAddDays(day, 1), day);
    assert.equal(daysBetween(day, next), 1, day);
    assert.equal(addDays(next, -1), day, day);
    day = next;
  }
  assert.equal(day, '2027-01-01');
});

test('Ergebnisse hängen nicht von der Zeitzone des Servers ab', () => {
  const moduleUrl = pathToFileURL(path.join(import.meta.dirname, '..', 'shared', 'progress.js')).href;
  const script = `
    import { addDays, daysBetween, streakDays, weekOf, zurichDay } from ${JSON.stringify(moduleUrl)};
    console.log(JSON.stringify([
      zurichDay(new Date('2026-10-29T23:00:00Z')), zurichDay(new Date('2026-03-29T22:00:00Z')),
      addDays('2026-03-28', 2), addDays('2026-10-24', 2), daysBetween('2026-10-24', '2026-10-26'),
      streakDays(new Set(['2026-10-24', '2026-10-25']), '2026-10-26'),
      weekOf('2026-10-30', () => 1).map((entry) => entry.day),
    ]));`;
  const expected = ['2026-10-30', '2026-03-30', '2026-03-30', '2026-10-26', 2, 2,
    ['2026-10-26', '2026-10-27', '2026-10-28', '2026-10-29', '2026-10-30', '2026-10-31', '2026-11-01']];
  for (const timeZone of ['UTC', 'Europe/Zurich', 'America/Los_Angeles', 'Pacific/Kiritimati']) {
    const run = spawnSync(process.execPath, ['--input-type=module', '-e', script], { env: { ...process.env, TZ: timeZone }, encoding: 'utf8' });
    assert.equal(run.status, 0, run.stderr);
    assert.deepEqual(JSON.parse(run.stdout), expected, timeZone);
  }
});

test('Tage in Folge: heute, bis gestern ohne Antwort heute, Lücken, ein ganzer Tag ohne Antwort', () => {
  const today = '2026-10-30';
  const streak = (/** @type {string[]} */ days) => streakDays(new Set(days), today);
  assert.equal(streak([]), 0, 'noch nie geantwortet');
  assert.equal(streak(['2026-10-30']), 1, 'nur heute');
  assert.equal(streak(['2026-10-30', '2026-10-29', '2026-10-28']), 3);
  assert.equal(streak(['2026-10-29', '2026-10-28']), 2, 'heute noch nichts: zählt bis gestern');
  assert.equal(streak(['2026-10-29']), 1, 'nur gestern');
  assert.equal(streak(['2026-10-28']), 0, 'vorgestern zuletzt: gestern war ein ganzer Tag ohne Antwort');
  assert.equal(streak(['2026-10-28', '2026-10-27', '2026-10-26']), 0);
  assert.equal(streak(['2026-10-30', '2026-10-29', '2026-10-27', '2026-10-26']), 2, 'Lücke am 28.');
  assert.equal(streak(['2026-10-29', '2026-10-27']), 1, 'ohne heute, Lücke am 28.');
  assert.equal(streak(['2026-10-30', '2026-10-28']), 1, 'heute ja, gestern nicht');
  // Über die Zeitumstellungen, Monats- und Jahreswechsel
  assert.equal(streakDays(new Set(['2026-03-27', '2026-03-28', '2026-03-29', '2026-03-30']), '2026-03-30'), 4);
  assert.equal(streakDays(new Set(['2026-10-24', '2026-10-25', '2026-10-26']), '2026-10-27'), 3);
  assert.equal(streakDays(new Set(['2026-09-30', '2026-10-01']), '2026-10-01'), 2);
  assert.equal(streakDays(new Set(['2026-12-30', '2026-12-31', '2027-01-01']), '2027-01-01'), 3);
  assert.equal(streakDays(new Set(['2026-12-31']), '2027-01-01'), 1);
});

test('Tage in Folge aus Zeitpunkten: Zürcher Mitternacht entscheidet, nicht UTC', () => {
  /** @param {string[]} times @param {string} now */
  const streak = (times, now) => streakDays(new Set(times.map(dayOf)), dayOf(now));
  // 2026-10-28T23:30Z ist in Zürich schon der 29. (00:30 MEZ)
  const times = ['2026-10-27T12:00:00Z', '2026-10-28T23:30:00Z', '2026-10-29T22:59:59Z'];
  assert.equal(streak(times, '2026-10-30T10:00:00Z'), 1, 'Zürich: 27. und 29., der 28. fehlt (in UTC wären es 3)');
  assert.equal(streak([...times, '2026-10-27T23:00:00Z'], '2026-10-30T10:00:00Z'), 3, '23:00Z am 27. ist der 28. in Zürich');
  assert.equal(streak([...times, '2026-10-27T23:00:00Z'], '2026-10-30T22:59:59Z'), 3, 'kurz vor Mitternacht: noch derselbe Tag');
  assert.equal(streak([...times, '2026-10-27T23:00:00Z'], '2026-10-30T23:00:00Z'), 0, 'Mitternacht: der 30. war ganz ohne Antwort');
});

test('weekOf: Montag bis Sonntag, künftige Tage null, vergangene ohne Antwort 0', () => {
  /** @type {string[]} */
  const asked = [];
  const counts = /** @type {Record<string, number>} */ ({ '2026-10-26': 3, '2026-10-28': 1, '2026-10-30': 2, '2026-10-31': 9 });
  const countOf = (/** @type {string} */ day) => {
    asked.push(day);
    return counts[day] ?? 0;
  };
  // Freitag
  assert.deepEqual(weekOf('2026-10-30', countOf), [
    { day: '2026-10-26', count: 3 }, { day: '2026-10-27', count: 0 }, { day: '2026-10-28', count: 1 },
    { day: '2026-10-29', count: 0 }, { day: '2026-10-30', count: 2 }, { day: '2026-10-31', count: null },
    { day: '2026-11-01', count: null },
  ]);
  assert.deepEqual(asked, ['2026-10-26', '2026-10-27', '2026-10-28', '2026-10-29', '2026-10-30'], 'künftige Tage werden nicht gezählt');

  // Montag: nur der Montag hat einen Wert
  assert.deepEqual(weekOf('2026-10-26', countOf), [
    { day: '2026-10-26', count: 3 }, { day: '2026-10-27', count: null }, { day: '2026-10-28', count: null },
    { day: '2026-10-29', count: null }, { day: '2026-10-30', count: null }, { day: '2026-10-31', count: null },
    { day: '2026-11-01', count: null },
  ]);
  // Sonntag: die ganze Woche hat Werte, der Sonntag gehört zur Woche davor (nicht zur nächsten)
  assert.deepEqual(weekOf('2026-11-01', countOf).map((entry) => [entry.day, entry.count]), [
    ['2026-10-26', 3], ['2026-10-27', 0], ['2026-10-28', 1], ['2026-10-29', 0], ['2026-10-30', 2], ['2026-10-31', 9], ['2026-11-01', 0],
  ]);
  const days = (/** @type {string} */ today) => weekOf(today, () => 0).map((entry) => entry.day);
  // Über den Monatswechsel (Mittwoch, 1. Juli)
  assert.deepEqual(days('2026-07-01'), ['2026-06-29', '2026-06-30', '2026-07-01', '2026-07-02', '2026-07-03', '2026-07-04', '2026-07-05']);
  // Über den Jahreswechsel: Freitag, 1.1.2027 und Sonntag, 4.1.2026
  assert.deepEqual(days('2027-01-01'), ['2026-12-28', '2026-12-29', '2026-12-30', '2026-12-31', '2027-01-01', '2027-01-02', '2027-01-03']);
  assert.deepEqual(days('2026-01-04'), ['2025-12-29', '2025-12-30', '2025-12-31', '2026-01-01', '2026-01-02', '2026-01-03', '2026-01-04']);
  // Wochen mit Zeitumstellung (beide enden am Umstellungssonntag): sieben verschiedene Tage
  assert.deepEqual(days('2026-03-29'), ['2026-03-23', '2026-03-24', '2026-03-25', '2026-03-26', '2026-03-27', '2026-03-28', '2026-03-29']);
  assert.deepEqual(days('2026-10-25'), ['2026-10-19', '2026-10-20', '2026-10-21', '2026-10-22', '2026-10-23', '2026-10-24', '2026-10-25']);
  assert.deepEqual(days('2026-03-30'), ['2026-03-30', '2026-03-31', '2026-04-01', '2026-04-02', '2026-04-03', '2026-04-04', '2026-04-05']);
});

test('percentDown: ganzzahlig abgerundet, ohne Rundungsfehler', () => {
  assert.equal(percentDown(29, 100), 29, '0.29 × 100 wäre 28.999…');
  assert.equal(percentDown(57, 100), 57);
  assert.equal(percentDown(29, 50), 58);
  assert.equal(percentDown(1, 3), 33);
  assert.equal(percentDown(2, 3), 66, 'abgerundet, nicht 67');
  assert.equal(percentDown(199, 200), 99, '99.5 bleibt 99');
  assert.equal(percentDown(7, 7), 100);
  assert.equal(percentDown(0, 5), 0);
  assert.equal(percentDown(0, 0), 0, 'nichts geteilt durch nichts: 0');
  assert.equal(percentDown(3, 0), 0);
  for (let whole = 1; whole <= 300; whole++) {
    for (let part = 0; part <= whole; part++) {
      assert.equal(percentDown(part, whole), Number((BigInt(part) * 100n) / BigInt(whole)), `${part}/${whole}`);
    }
  }
});

test('objectiveStanding: keine Fragen, nicht begonnen, genau 80 % gemeistert, 79 % nicht', () => {
  assert.deepEqual(objectiveStanding({ questions: 0, mastered: 0, answered: 0 }), { percent: 0, status: 'no_questions' });
  assert.deepEqual(objectiveStanding({ questions: 0, mastered: 0, answered: 7 }), { percent: 0, status: 'no_questions' },
    'alle Fragen zurückgezogen: ohne aktive Fragen gibt es nichts zu üben');
  assert.deepEqual(objectiveStanding({ questions: 4, mastered: 0, answered: 0 }), { percent: 0, status: 'not_started' });
  assert.deepEqual(objectiveStanding({ questions: 4, mastered: 0, answered: 1 }), { percent: 0, status: 'in_progress' });
  assert.deepEqual(objectiveStanding({ questions: 4, mastered: 3, answered: 9 }), { percent: 75, status: 'in_progress' });
  assert.deepEqual(objectiveStanding({ questions: 4, mastered: 4, answered: 8 }), { percent: 100, status: 'mastered' });
  assert.deepEqual(objectiveStanding({ questions: 5, mastered: 4, answered: 8 }), { percent: 80, status: 'mastered' }, 'genau 80 %');
  assert.deepEqual(objectiveStanding({ questions: 10, mastered: 8, answered: 8 }), { percent: 80, status: 'mastered' });
  assert.deepEqual(objectiveStanding({ questions: 15, mastered: 12, answered: 12 }), { percent: 80, status: 'mastered' });
  assert.deepEqual(objectiveStanding({ questions: 100, mastered: 80, answered: 1 }), { percent: 80, status: 'mastered' });
  assert.deepEqual(objectiveStanding({ questions: 100, mastered: 79, answered: 1 }), { percent: 79, status: 'in_progress' });
  assert.deepEqual(objectiveStanding({ questions: 1000, mastered: 799, answered: 1 }), { percent: 79, status: 'in_progress' },
    '79.9 % ist nicht gemeistert');
  assert.deepEqual(objectiveStanding({ questions: 100, mastered: 29, answered: 1 }), { percent: 29, status: 'in_progress' }, '29, nicht 28');
  assert.deepEqual(objectiveStanding({ questions: 3, mastered: 2, answered: 1 }), { percent: 66, status: 'in_progress' });

  // Alle Kombinationen bis 120 Fragen: Prozent ganzzahlig, gemeistert genau ab m/q ≥ 4/5
  for (let questions = 1; questions <= 120; questions++) {
    for (let mastered = 0; mastered <= questions; mastered++) {
      assert.deepEqual(objectiveStanding({ questions, mastered, answered: 1 }), {
        percent: Number((BigInt(mastered) * 100n) / BigInt(questions)),
        status: 5 * mastered >= 4 * questions ? 'mastered' : 'in_progress',
      }, `${mastered}/${questions}`);
    }
  }
});

test('overallPercent: Mittelwert der genauen Anteile, abgerundet; Ziele ohne Fragen zählen 0', () => {
  assert.equal(overallPercent([]), 0);
  const of = (/** @type {Array<[number, number]>} */ pairs) => overallPercent(pairs.map(([mastered, questions]) => ({ questions, mastered })));
  assert.equal(of([[1, 3], [1, 3], [1, 3]]), 33);
  assert.equal(of([[2, 3], [2, 3], [2, 3]]), 66);
  assert.equal(of([[1, 3], [2, 3]]), 50, '33.3… + 66.6… = 100 genau');
  assert.equal(of([[1, 3], [2, 6], [3, 9]]), 33);
  assert.equal(of([[1, 3], [2, 3], [3, 3]]), 66);
  assert.equal(of([[3, 3], [3, 3], [0, 3]]), 66);
  assert.equal(of([[1, 2], [5, 6], [1, 6]]), 50, 'genau 50, mit Gleitkomma 49.999…');
  assert.equal(of([[1, 1], [5, 6], [5, 12]]), 75, 'genau 75, mit Gleitkomma 74.999…');
  assert.equal(of([[2, 3]]), 66, 'abgerundet, nicht 67');
  assert.equal(of([[1, 2], [2, 3]]), 58);
  assert.equal(of([[79, 100], [80, 100]]), 79, '79.5 wird 79');
  assert.equal(of([[4, 4], [4, 4], [0, 0]]), 66, 'Ziel ohne Fragen zählt 0: 200 / 3');
  assert.equal(of([[4, 4], [0, 0]]), 50);
  assert.equal(of([[0, 0]]), 0);
  assert.equal(of([[0, 0], [0, 0]]), 0);
  assert.equal(of([[4, 4], [4, 4], [4, 4]]), 100);
  assert.equal(of([[3, 4], [4, 4], [4, 4]]), 91);

  // Alle Kombinationen für drei Ziele mit 0–8 Fragen und vier Ziele mit 0–5 Fragen, exakt verglichen
  /** @type {(max: number) => Array<{ questions: number, mastered: number }>} */
  const options = (max) => Array.from({ length: max + 1 }, (_, q) => Array.from({ length: q + 1 }, (__, m) => ({ questions: q, mastered: m }))).flat();
  const upTo8 = options(8);
  for (const a of upTo8) for (const b of upTo8) for (const c of upTo8) {
    const objectives = [a, b, c];
    assert.equal(overallPercent(objectives), exactOverall(objectives), JSON.stringify(objectives));
  }
  const upTo5 = options(5);
  for (const a of upTo5) for (const b of upTo5) for (const c of upTo5) for (const d of upTo5) {
    const objectives = [a, b, c, d];
    assert.equal(overallPercent(objectives), exactOverall(objectives), JSON.stringify(objectives));
  }
});

test('readiness: no_date, passed, too_few_answers und ready', () => {
  const twenty = Array(20).fill(1);
  assert.deepEqual(readiness({ daysLeft: null, answered: 30, recent: twenty, overall: 80 }),
    { state: 'no_date', answered: 30, recentCorrect: null, percent: null });
  assert.deepEqual(readiness({ daysLeft: -1, answered: 30, recent: twenty, overall: 80 }),
    { state: 'passed', answered: 30, recentCorrect: null, percent: null }, 'gestern: vorbei, auch mit genug Antworten');
  assert.deepEqual(readiness({ daysLeft: -200, answered: 0, recent: [], overall: 0 }),
    { state: 'passed', answered: 0, recentCorrect: null, percent: null });
  assert.deepEqual(readiness({ daysLeft: 0, answered: 19, recent: twenty.slice(1), overall: 80 }),
    { state: 'too_few_answers', answered: 19, recentCorrect: null, percent: null }, '19 Antworten reichen nicht');
  assert.deepEqual(readiness({ daysLeft: 30, answered: 0, recent: [], overall: 0 }),
    { state: 'too_few_answers', answered: 0, recentCorrect: null, percent: null });
  assert.deepEqual(readiness({ daysLeft: 0, answered: 20, recent: twenty, overall: 50 }),
    { state: 'ready', answered: 20, recentCorrect: 20, percent: 50 }, 'Prüfung heute: noch bereit');
  // 15 von 20 richtig, Overall 66: 66 × 15 / 20 = 49.5 → 49
  const fifteen = [1, 1, 0, 1, 1, 1, 0, 1, 1, 1, 1, 0, 1, 1, 1, 1, 0, 1, 1, 0];
  assert.deepEqual(readiness({ daysLeft: 10, answered: 30, recent: fifteen, overall: 66 }),
    { state: 'ready', answered: 30, recentCorrect: 15, percent: 49 });
  // 33 × 7 / 20 = 11.55 → 11
  assert.deepEqual(readiness({ daysLeft: 1, answered: 20, recent: [...Array(7).fill(1), ...Array(13).fill(0)], overall: 33 }),
    { state: 'ready', answered: 20, recentCorrect: 7, percent: 11 });
  assert.deepEqual(readiness({ daysLeft: 3, answered: 25, recent: Array(20).fill(0), overall: 90 }),
    { state: 'ready', answered: 25, recentCorrect: 0, percent: 0 });
  assert.deepEqual(readiness({ daysLeft: 3, answered: 25, recent: twenty, overall: 100 }),
    { state: 'ready', answered: 25, recentCorrect: 20, percent: 100 });
  // Nur die letzten 20 zählen (neueste zuerst): ältere richtige Antworten dahinter ändern nichts
  assert.deepEqual(readiness({ daysLeft: 3, answered: 25, recent: [...Array(10).fill(0), ...Array(15).fill(1)], overall: 60 }),
    { state: 'ready', answered: 25, recentCorrect: 10, percent: 30 });
});

test('Prüfungsdatum gegen den Zürcher Tag: kurz nach Mitternacht ist gestern vorbei, heute noch bereit', () => {
  // 2026-10-29T23:30Z ist in Zürich schon der 30. (in UTC noch der 29.)
  const today = dayOf('2026-10-29T23:30:00Z');
  assert.equal(today, '2026-10-30');
  const recent = Array(20).fill(1);
  const at = (/** @type {string} */ examDate) => readiness({ daysLeft: daysBetween(today, examDate), answered: 20, recent, overall: 40 });
  assert.equal(daysBetween(today, '2026-10-30'), 0);
  assert.deepEqual(at('2026-10-30'), { state: 'ready', answered: 20, recentCorrect: 20, percent: 40 });
  assert.equal(daysBetween(today, '2026-10-29'), -1);
  assert.equal(at('2026-10-29').state, 'passed');
  assert.equal(daysBetween(today, '2026-11-02'), 3);
  assert.equal(daysBetween(dayOf('2026-03-28T23:30:00Z'), '2026-04-01'), 3, 'über die Umstellung im März');
  assert.equal(daysBetween(dayOf('2026-10-24T22:30:00Z'), '2026-10-27'), 2, 'über die Umstellung im Oktober');
});
