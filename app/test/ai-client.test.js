// KI-Client (server/ai/client.js) mit dem echten SDK, aber einem fetch mit aufgezeichneten,
// synthetischen Antworten: Form der Anfrage, Stop-Gründe, kaputte Ausgaben, Ratenlimit mit
// Wartezeit und Wiederholungen des SDK, Serverfehler, höchstens zwei gleichzeitige Aufrufe,
// Kostenschätzung (auch über alle Versuche eines Fallbacks), Obergrenze fürs Budget. Keine Anfrage
// verlässt den Prozess.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { z } from 'zod';
import { AiError, EFFORT, MODEL, createAi, estimateCost, worstCaseCost } from '../server/ai/client.js';
import { ExerciseOutput } from '../server/ai/exercises.js';
import { aiQuestions, apiError, apiMessage, deferred, scriptedFetch, until } from './helpers/ai-fakes.js';

const API_KEY = 'sk-ant-test-only-never-sent';
const Small = z.object({ answer: z.number() });

/**
 * @param {Promise<unknown>} promise
 * @param {string} code
 */
async function rejectsWith(promise, code) {
  /** @type {AiError | null} */
  let caught = null;
  try {
    await promise;
  } catch (error) {
    assert.ok(error instanceof AiError, `AiError erwartet, bekommen: ${error}`);
    caught = error;
  }
  assert.ok(caught, `Fehler «${code}» erwartet, aber der Aufruf gelang`);
  assert.equal(caught.code, code);
  return caught;
}

const near = (/** @type {number} */ actual, /** @type {number} */ expected) => assert.ok(Math.abs(actual - expected) < 1e-12, `${actual} ≠ ${expected}`);

test('Anfrage an die API: Modell, Beta-Header, Fallback, effort, JSON-Schema, Cache am Systemtext', async () => {
  const questions = aiQuestions(1);
  const { fetchImpl, requests } = scriptedFetch([apiMessage({ text: JSON.stringify({ questions }) })]);
  const ai = createAi({ apiKey: API_KEY, fetchImpl, maxRetries: 0 });
  const result = await ai.generate({ system: 'SYSTEMTEXT mit Modul', content: 'Write 8 questions for learning objective 1: «Ziel»', schema: ExerciseOutput });

  assert.equal(requests.length, 1);
  const [sent] = requests;
  assert.equal(sent.method, 'POST');
  assert.equal(new URL(sent.url).pathname, '/v1/messages');
  assert.equal(sent.headers['anthropic-beta'], 'server-side-fallback-2026-07-01');
  assert.equal(sent.headers['x-stainless-retry-count'], '0');
  const { body } = sent;
  assert.equal(body.model, 'claude-opus-5-5');
  assert.equal(MODEL, 'claude-opus-5-5');
  assert.equal(body.max_tokens, 16000);
  assert.equal(body.fallbacks, 'default');
  assert.equal(body.betas, undefined, 'betas gehen als Header, nicht im Body');
  assert.equal(body.stream, undefined);
  assert.equal(body.output_config.effort, 'medium');
  assert.equal(EFFORT, 'medium');
  const format = body.output_config.format;
  assert.equal(format.type, 'json_schema');
  assert.equal(format.parse, undefined, 'die Prüffunktion bleibt im Prozess');
  assert.equal(format.schema.type, 'object');
  assert.deepEqual(format.schema.required, ['questions']);
  assert.equal(format.schema.additionalProperties, false);
  const item = format.schema.properties.questions.items;
  assert.deepEqual([...item.required].sort(), ['correct', 'explanation', 'hint', 'options', 'prompt']);
  assert.equal(item.additionalProperties, false);
  assert.equal(item.properties.correct.type, 'integer');
  assert.deepEqual(body.system, [{ type: 'text', text: 'SYSTEMTEXT mit Modul', cache_control: { type: 'ephemeral' } }]);
  assert.deepEqual(body.messages, [{ role: 'user', content: 'Write 8 questions for learning objective 1: «Ziel»' }]);
  assert.equal(body.thinking, undefined, 'Opus 5.5 lehnt thinking disabled ab: keine Angabe');

  // Antwort: Daten, Modell, Stop-Grund, Tokens, Kosten
  assert.deepEqual(result.data, { questions });
  assert.equal(result.model, 'claude-opus-5-5');
  assert.equal(result.stopReason, 'end_turn');
  assert.deepEqual(result.tokens, { input: 2100, output: 1800, cacheRead: 0, cacheWrite: 2500 });
  near(result.costUsd, (2100 * 4 + 1800 * 20 + 2500 * 5) / 1_000_000);
  assert.ok(result.durationMs >= 0);
});

test('Mehrere Textblöcke werden zusammengesetzt; fehlende Cache-Angaben zählen als 0', async () => {
  const response = apiMessage({ usage: { input_tokens: 10, output_tokens: 20 } });
  /** @type {any} */ (response.body).content = [{ type: 'text', text: '{"answer":' }, { type: 'text', text: '42}' }];
  const { fetchImpl } = scriptedFetch([response]);
  const result = await createAi({ apiKey: API_KEY, fetchImpl, maxRetries: 0 }).generate({ system: 's', content: 'c', schema: Small });
  assert.deepEqual(result.data, { answer: 42 });
  assert.deepEqual(result.tokens, { input: 10, output: 20, cacheRead: 0, cacheWrite: 0 });
});

test('refusal: eigener Fehler mit Tokens und Kosten, nicht wiederholbar, kein zweiter Versuch', async () => {
  const { fetchImpl, requests } = scriptedFetch([apiMessage({ text: null, stopReason: 'refusal', usage: { input_tokens: 500, output_tokens: 3 } })]);
  const error = await rejectsWith(createAi({ apiKey: API_KEY, fetchImpl, maxRetries: 3 }).generate({ system: 's', content: 'c', schema: Small }), 'refusal');
  assert.equal(error.retryable, false);
  assert.equal(error.meta.stopReason, 'refusal');
  assert.deepEqual(error.meta.tokens, { input: 500, output: 3, cacheRead: 0, cacheWrite: 0 });
  near(Number(error.meta.costUsd), (500 * 4 + 3 * 20) / 1_000_000);
  assert.equal(requests.length, 1);
});

test('max_tokens: abgeschnittene Ausgabe ist ein eigener Fehler, auch wenn der Text zufällig gültig wäre', async () => {
  const { fetchImpl } = scriptedFetch([
    apiMessage({ text: '{"questions":[{"prompt":"Abgeschn', stopReason: 'max_tokens' }),
    apiMessage({ text: '{"answer":1}', stopReason: 'max_tokens' }),
  ]);
  const ai = createAi({ apiKey: API_KEY, fetchImpl, maxRetries: 0 });
  const error = await rejectsWith(ai.generate({ system: 's', content: 'c', schema: ExerciseOutput }), 'max_tokens');
  assert.equal(error.retryable, false);
  assert.equal(error.meta.stopReason, 'max_tokens');
  await rejectsWith(ai.generate({ system: 's', content: 'c', schema: Small }), 'max_tokens');
});

test('Leere, null- und schemawidrige Ausgaben: invalid_output (nicht wiederholbar)', async () => {
  const cases = [
    ['null', 'null'],
    ['kein Textblock', null],
    ['leerer Text', ''],
    ['Prosa statt JSON', 'Hier sind deine Fragen: …'],
    ['falscher Typ', '{"questions":"keine"}'],
    ['fehlende Felder', '{"questions":[{"prompt":"x"}]}'],
    ['Zahl als Text', '{"questions":[{"prompt":"x","options":["a","b","c","d"],"correct":"0","explanation":"e","hint":null}]}'],
    ['Kommazahl als Index', '{"questions":[{"prompt":"x","options":["a","b","c","d"],"correct":1.5,"explanation":"e","hint":null}]}'],
  ];
  const { fetchImpl } = scriptedFetch(cases.map(([, text]) => apiMessage({ text })));
  const ai = createAi({ apiKey: API_KEY, fetchImpl, maxRetries: 0 });
  for (const [label] of cases) {
    const error = await rejectsWith(ai.generate({ system: 's', content: 'c', schema: ExerciseOutput }), 'invalid_output');
    assert.equal(error.retryable, false, String(label));
    assert.equal(error.meta.stopReason, 'end_turn', String(label));
    assert.ok(Number(error.meta.costUsd) > 0, `${label}: Kosten trotzdem erfasst`);
  }
});

test('429 mit Wartezeit: Das SDK wartet laut retry-after-ms (nicht retry-after) und versucht es erneut', async () => {
  const limited = apiError(429, { 'retry-after-ms': '5', 'retry-after': '30' }, 'rate_limit_error');
  const { fetchImpl, requests } = scriptedFetch([limited, limited, apiMessage({ text: '{"answer":7}' })]);
  const started = Date.now();
  const result = await createAi({ apiKey: API_KEY, fetchImpl, maxRetries: 3 }).generate({ system: 's', content: 'c', schema: Small });
  assert.deepEqual(result.data, { answer: 7 });
  assert.deepEqual(requests.map((r) => r.headers['x-stainless-retry-count']), ['0', '1', '2']);
  assert.ok(Date.now() - started < 5000, 'retry-after-ms gilt vor retry-after (30 s)');
  // Jeder Versuch ist dieselbe Anfrage
  assert.deepEqual(requests[2].body, requests[0].body);
});

test('429 bis zuletzt: rate_limited, wiederholbar, Wartezeit aus retry-after; Anzahl Versuche = maxRetries + 1', async () => {
  const limited = apiError(429, { 'retry-after-ms': '1', 'retry-after': '42' }, 'rate_limit_error');
  const twice = scriptedFetch([limited, limited, limited]);
  const error = await rejectsWith(createAi({ apiKey: API_KEY, fetchImpl: twice.fetchImpl, maxRetries: 2 })
    .generate({ system: 's', content: 'c', schema: Small }), 'rate_limited');
  assert.equal(error.retryable, true);
  assert.equal(error.retryAfterMs, 42_000);
  assert.equal(twice.requests.length, 3);
  assert.deepEqual(twice.requests.map((r) => r.headers['x-stainless-retry-count']), ['0', '1', '2']);

  // Ohne retry-after: keine Wartezeit vorgegeben; maxRetries 0: genau ein Versuch
  const once = scriptedFetch([apiError(429, { 'retry-after-ms': '1' }, 'rate_limit_error')]);
  const bare = await rejectsWith(createAi({ apiKey: API_KEY, fetchImpl: once.fetchImpl, maxRetries: 0 })
    .generate({ system: 's', content: 's', schema: Small }), 'rate_limited');
  assert.equal(bare.retryAfterMs, undefined);
  assert.equal(once.requests.length, 1);
});

test('Serverfehler (500, 503, 529) und Netzfehler: unavailable und wiederholbar; 529 wiederholt das SDK selbst', async () => {
  for (const status of [500, 503, 529]) {
    const { fetchImpl, requests } = scriptedFetch([apiError(status, { 'retry-after-ms': '1' }, status === 529 ? 'overloaded_error' : 'api_error')]);
    const error = await rejectsWith(createAi({ apiKey: API_KEY, fetchImpl, maxRetries: 0 }).generate({ system: 's', content: 'c', schema: Small }), 'unavailable');
    assert.equal(error.retryable, true, String(status));
    assert.equal(requests.length, 1);
  }
  const network = scriptedFetch([new TypeError('fetch failed')]);
  const offline = await rejectsWith(createAi({ apiKey: API_KEY, fetchImpl: network.fetchImpl, maxRetries: 0 })
    .generate({ system: 's', content: 'c', schema: Small }), 'unavailable');
  assert.equal(offline.retryable, true);

  const overloaded = scriptedFetch([apiError(529, { 'retry-after-ms': '1' }, 'overloaded_error'), apiMessage({ text: '{"answer":3}' })]);
  const result = await createAi({ apiKey: API_KEY, fetchImpl: overloaded.fetchImpl, maxRetries: 1 }).generate({ system: 's', content: 'c', schema: Small });
  assert.deepEqual(result.data, { answer: 3 });
  assert.equal(overloaded.requests.length, 2);
});

test('Andere API-Fehler (400, 401, 403, 404, 413): rejected, ohne neuen Versuch; eine Logzeile mit Status, Fehlerart und Request-ID, ohne Inhalte', async () => {
  for (const status of [400, 401, 403, 404, 413]) {
    const failing = apiError(status, { 'request-id': `req_abgelehnt_${status}` }, status === 401 ? 'authentication_error' : 'invalid_request_error');
    /** @type {any} */ (failing.body).error.message = 'Antwort mit Inhalt GEHEIMER-SYSTEMTEXT';
    const { fetchImpl, requests } = scriptedFetch([failing]);
    /** @type {string[]} */
    const lines = [];
    const original = console.error;
    console.error = (...args) => void lines.push(args.map(String).join(' '));
    try {
      const error = await rejectsWith(createAi({ apiKey: API_KEY, fetchImpl, maxRetries: 3 })
        .generate({ system: 'GEHEIMER-SYSTEMTEXT', content: 'GEHEIME-ANFRAGE', schema: Small }), 'rejected');
      assert.equal(error.retryable, false, String(status));
    } finally {
      console.error = original;
    }
    assert.equal(requests.length, 1, `${status}: kein zweiter Versuch`);
    assert.equal(lines.length, 1, `${status}: genau eine Logzeile`);
    assert.match(lines[0], new RegExp(`Status ${status}\\b`));
    assert.ok(lines[0].includes(status === 401 ? 'authentication_error' : 'invalid_request_error'), lines[0]);
    assert.ok(lines[0].includes(`req_abgelehnt_${status}`), lines[0]);
    assert.doesNotMatch(lines[0], /GEHEIM|sk-ant/);
  }
});

test('Fallback auf ein anderes Modell: Antwort nennt es, Kosten nach seinen Preisen', async () => {
  const usage = { input_tokens: 1000, output_tokens: 1000, cache_read_input_tokens: 1000, cache_creation_input_tokens: 1000 };
  const { fetchImpl } = scriptedFetch([apiMessage({ text: '{"answer":1}', model: 'claude-opus-5', usage })]);
  const result = await createAi({ apiKey: API_KEY, fetchImpl, maxRetries: 0 }).generate({ system: 's', content: 'c', schema: Small });
  assert.equal(result.model, 'claude-opus-5');
  near(result.costUsd, (1000 * 5 + 1000 * 25 + 1000 * 0.5 + 1000 * 6.25) / 1_000_000);
});

test('Kostenschätzung: USD pro Million Token; Cache schreiben = 1,25 × Eingabe; unbekanntes Modell vorsichtig teuer', () => {
  const million = { input: 1_000_000, output: 1_000_000, cacheRead: 1_000_000, cacheWrite: 1_000_000 };
  near(estimateCost('claude-opus-5-5', million), 4 + 20 + 0.2 + 5);
  near(estimateCost('claude-opus-5', million), 5 + 25 + 0.5 + 6.25);
  near(estimateCost('claude-opus-4-8', million), 5 + 25 + 0.5 + 6.25);
  near(estimateCost('claude-erfunden-9', million), 10 + 50 + 1 + 12.5);
  near(estimateCost('claude-opus-5-5', { input: 2100, output: 1800, cacheRead: 0, cacheWrite: 2500 }), 0.0569);
  near(estimateCost('claude-opus-5-5', { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }), 0);
  for (const model of ['claude-opus-5-5', 'claude-opus-5', 'claude-opus-4-8', 'claude-erfunden-9']) {
    const input = estimateCost(model, { input: 1_000_000, output: 0, cacheRead: 0, cacheWrite: 0 });
    const write = estimateCost(model, { input: 0, output: 0, cacheRead: 0, cacheWrite: 1_000_000 });
    near(write, input * 1.25);
  }
});

test('worstCaseCost: zwei Versuche (abgelehnt, dann Fallback) mit voller Ausgabe und Eingabe ≈ Zeichen/2 zum teuersten bekannten Preis', () => {
  near(worstCaseCost(0), 2 * 16_000 * 25 / 1_000_000);
  near(worstCaseCost(1001), 2 * (501 * 5 + 16_000 * 25) / 1_000_000);
  near(worstCaseCost(4000), 2 * (2000 * 5 + 16_000 * 25) / 1_000_000);
  // Liegt über einem Fallback-Lauf aus zwei Versuchen bekannter Modelle mit so viel Eingabe (ohne Cache-Zuschlag)
  for (const model of ['claude-opus-5-5', 'claude-opus-5', 'claude-opus-4-8']) {
    assert.ok(worstCaseCost(4000) >= 2 * estimateCost(model, { input: 2000, output: 16_000, cacheRead: 0, cacheWrite: 0 }), model);
  }
});

test('Fallback mit usage.iterations: Tokens und Kosten aller Versuche zusammen, jeder zu seinem Modell', async () => {
  const response = apiMessage({ text: '{"answer":5}', model: 'claude-opus-5' });
  /** @type {any} */ (response.body).usage = {
    input_tokens: 1, output_tokens: 1, cache_read_input_tokens: 0, cache_creation_input_tokens: 0,
    iterations: [
      { type: 'message', model: 'claude-opus-5-5', input_tokens: 1000, output_tokens: 200, cache_read_input_tokens: 0, cache_creation_input_tokens: 3000 },
      { type: 'fallback_message', model: 'claude-opus-5', input_tokens: 1100, output_tokens: 900, cache_read_input_tokens: 0, cache_creation_input_tokens: 3000 },
      { type: 'compaction', model: 'claude-opus-5', input_tokens: 999_999, output_tokens: 999_999 },
      { type: 'message', model: null, input_tokens: 10, output_tokens: 10 },
    ],
  };
  const { fetchImpl } = scriptedFetch([response]);
  const result = await createAi({ apiKey: API_KEY, fetchImpl, maxRetries: 0 }).generate({ system: 's', content: 'c', schema: Small });
  assert.equal(result.model, 'claude-opus-5');
  assert.deepEqual(result.tokens, { input: 2110, output: 1110, cacheRead: 0, cacheWrite: 6000 });
  near(result.costUsd, estimateCost('claude-opus-5-5', { input: 1000, output: 200, cacheRead: 0, cacheWrite: 3000 })
    + estimateCost('claude-opus-5', { input: 1100, output: 900, cacheRead: 0, cacheWrite: 3000 })
    + estimateCost('claude-opus-5-5', { input: 10, output: 10, cacheRead: 0, cacheWrite: 0 }));
});

test('Abgelehnt trotz Fallback: Kosten aller Versuche stehen im Fehler', async () => {
  const response = apiMessage({ text: null, stopReason: 'refusal', model: 'claude-opus-5' });
  /** @type {any} */ (response.body).usage = {
    input_tokens: 0, output_tokens: 0,
    iterations: [
      { type: 'message', model: 'claude-opus-5-5', input_tokens: 500, output_tokens: 50 },
      { type: 'fallback_message', model: 'claude-opus-5', input_tokens: 500, output_tokens: 30 },
    ],
  };
  const { fetchImpl } = scriptedFetch([response]);
  const error = await rejectsWith(createAi({ apiKey: API_KEY, fetchImpl, maxRetries: 0 }).generate({ system: 's', content: 'c', schema: Small }), 'refusal');
  assert.deepEqual(error.meta.tokens, { input: 1000, output: 80, cacheRead: 0, cacheWrite: 0 });
  near(Number(error.meta.costUsd), (500 * 4 + 50 * 20 + 500 * 5 + 30 * 25) / 1_000_000);
});

test('Ohne passende iterations gilt usage selbst', async () => {
  for (const iterations of [[], [{ type: 'compaction', input_tokens: 5, output_tokens: 5 }]]) {
    const response = apiMessage({ text: '{"answer":1}' });
    /** @type {any} */ (response.body).usage = { input_tokens: 100, output_tokens: 50, iterations };
    const { fetchImpl } = scriptedFetch([response]);
    const result = await createAi({ apiKey: API_KEY, fetchImpl, maxRetries: 0 }).generate({ system: 's', content: 'c', schema: Small });
    assert.deepEqual(result.tokens, { input: 100, output: 50, cacheRead: 0, cacheWrite: 0 });
    near(result.costUsd, (100 * 4 + 50 * 20) / 1_000_000);
  }
});

test('Höchstens zwei Aufrufe gleichzeitig; ein fertiger (auch gescheiterter) gibt den Platz frei', async () => {
  const gates = [deferred(), deferred(), deferred(), deferred()];
  const { fetchImpl, requests } = scriptedFetch([
    { ...apiMessage({ text: null, stopReason: 'refusal' }), wait: gates[0].promise },
    { ...apiMessage({ text: '{"answer":2}' }), wait: gates[1].promise },
    { ...apiMessage({ text: '{"answer":3}' }), wait: gates[2].promise },
    { ...apiMessage({ text: '{"answer":4}' }), wait: gates[3].promise },
  ]);
  const ai = createAi({ apiKey: API_KEY, fetchImpl, maxRetries: 0 });
  const calls = [1, 2, 3, 4].map(() => ai.generate({ system: 's', content: 'c', schema: Small }).then(
    (result) => result.data.answer, (error) => (error instanceof AiError ? error.code : 'anderer Fehler'),
  ));
  await until(() => requests.length === 2);
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.equal(requests.length, 2, 'der dritte wartet');
  gates[0].resolve();
  await until(() => requests.length === 3);
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.equal(requests.length, 3, 'der vierte wartet noch');
  for (const gate of gates.slice(1)) gate.resolve();
  assert.deepEqual(await Promise.all(calls), ['refusal', 2, 3, 4]);
  assert.equal(requests.length, 4);
});
