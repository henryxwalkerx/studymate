// Ersatz für die Claude API in Tests: synthetische, aufgezeichnete Antworten. Nie ein echter Aufruf.
// - fakeAi: ein Ai-Objekt (wie createAi), dessen Antworten der Test bestimmt; zählt die Aufrufe,
// - scriptedFetch: fetch für das echte SDK (createAi({ fetchImpl })), das Anfragen festhält,
// - aiQuestions: gültige erfundene Fragen zu einem Handlungsziel (keine Inhalte des Modulbaukastens).
import { AiError, estimateCost } from '../../server/ai/client.js';

/**
 * Gültige KI-Fragen (Form wie ExerciseOutput) zu einem Handlungsziel.
 * @param {number} objective
 * @param {number} [count]
 * @param {string} [tag] macht Texte eines Laufs unterscheidbar
 */
export function aiQuestions(objective, count = 8, tag = 'a') {
  return Array.from({ length: count }, (_, i) => {
    const id = `${tag}${objective}.${i + 1}`;
    // Die richtige Option steht mal hier, mal dort
    const correct = i % 4;
    const options = [`Falsch ${id}a`, `Falsch ${id}b`, `Falsch ${id}c`];
    options.splice(correct, 0, `Richtig ${id}`);
    return {
      prompt: `KI-Frage ${tag} Ziel ${objective} Nr. ${i + 1}: Welche Option stimmt?`,
      options,
      correct,
      explanation: `Erklärung ${tag} Ziel ${objective} Nr. ${i + 1}.`,
      hint: i % 2 === 0 ? `Tipp ${tag} Ziel ${objective} Nr. ${i + 1}.` : null,
    };
  });
}

/** Handlungsziel aus dem Text der Anfrage («… learning objective 2: …») */
export const objectiveOf = (/** @type {unknown} */ content) => Number(/learning objective (\d+)/.exec(String(content))?.[1]);

/**
 * Antwort eines erfolgreichen Aufrufs (wie generate sie liefert).
 * @param {unknown} data
 * @param {{ model?: string, tokens?: { input: number, output: number, cacheRead: number, cacheWrite: number }, costUsd?: number }} [meta]
 */
export function callResult(data, { model = 'claude-opus-5-5', tokens = { input: 1200, output: 900, cacheRead: 3000, cacheWrite: 0 }, costUsd } = {}) {
  return { data, model, stopReason: 'end_turn', tokens, costUsd: costUsd ?? estimateCost(model, tokens), durationMs: 5 };
}

/**
 * @typedef {{ system: string, content: unknown, schema: unknown, objective: number }} FakeCall
 */

/**
 * KI-Ersatz. respond bekommt den Aufruf und gibt das Ergebnis zurück (oder wirft einen AiError).
 * Ohne respond: acht gültige Fragen pro Ziel.
 * @param {(call: FakeCall, index: number) => unknown} [respond]
 */
export function fakeAi(respond = (call) => callResult({ questions: aiQuestions(call.objective) })) {
  /** @type {FakeCall[]} */
  const calls = [];
  const ai = {
    /** @param {{ system: string, content: unknown, schema: unknown }} request */
    async generate(request) {
      const call = { ...request, objective: objectiveOf(request.content) };
      calls.push(call);
      return respond(call, calls.length - 1);
    },
  };
  return { ai: /** @type {import('../../server/ai/client.js').Ai} */ (/** @type {unknown} */ (ai)), calls };
}

/**
 * AiError mit Metadaten wie vom Client (Tokens und Kosten auch bei Ablehnung).
 * @param {import('../../server/ai/client.js').AiErrorCode} code
 * @param {number} [retryAfterMs]
 */
export function aiError(code, retryAfterMs) {
  const tokens = { input: 800, output: 40, cacheRead: 0, cacheWrite: 0 };
  const meta = code === 'rate_limited' || code === 'unavailable' || code === 'rejected' ? {}
    : { model: 'claude-opus-5-5', stopReason: code === 'invalid_output' ? 'end_turn' : code, tokens, costUsd: estimateCost('claude-opus-5-5', tokens), durationMs: 3 };
  return new AiError(code, meta, retryAfterMs);
}

/** Ein Versprechen, das der Test von aussen auflöst */
export function deferred() {
  /** @type {(value?: any) => void} */
  let resolve = () => {};
  /** @type {(error: unknown) => void} */
  let reject = () => {};
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

/**
 * Wartet, bis eine Bedingung gilt (höchstens timeoutMs).
 * @param {() => boolean} condition
 * @param {number} [timeoutMs]
 */
export async function until(condition, timeoutMs = 2000) {
  const start = Date.now();
  while (!condition()) {
    if (Date.now() - start > timeoutMs) throw new Error('Bedingung nicht erfüllt (Zeitüberschreitung)');
    await new Promise((resolve) => setTimeout(resolve, 2));
  }
}

/**
 * Antwort der Messages API (aufgezeichnet, gekürzt).
 * @param {{ text?: string | null, stopReason?: string, model?: string,
 *   usage?: { input_tokens: number, output_tokens: number, cache_read_input_tokens?: number, cache_creation_input_tokens?: number } }} [message]
 */
export function apiMessage({ text = '{"questions":[]}', stopReason = 'end_turn', model = 'claude-opus-5-5',
  usage = { input_tokens: 2100, output_tokens: 1800, cache_read_input_tokens: 0, cache_creation_input_tokens: 2500 } } = {}) {
  return {
    status: 200,
    body: {
      id: 'msg_test_0001',
      type: 'message',
      role: 'assistant',
      model,
      content: text === null ? [] : [{ type: 'text', text }],
      stop_reason: stopReason,
      stop_sequence: null,
      usage,
    },
  };
}

/**
 * @typedef {{ status: number, body?: unknown, headers?: Record<string, string>, wait?: Promise<unknown> } | Error} ScriptStep
 *   Error: fetch scheitert (Netzfehler); wait: Antwort erst, wenn das Versprechen erfüllt ist
 */

/**
 * fetch für das SDK mit festgelegten Antworten der Reihe nach. Hält jede Anfrage fest
 * (URL, Header, JSON-Body). Mehr Anfragen als Antworten: Testfehler.
 * @param {ScriptStep[]} steps
 */
export function scriptedFetch(steps) {
  /** @type {Array<{ url: string, method: string, headers: Record<string, string>, body: any }>} */
  const requests = [];
  let next = 0;
  /** @type {typeof globalThis.fetch} */
  const fetchImpl = async (url, init = {}) => {
    requests.push({
      url: String(url),
      method: String(init.method),
      headers: Object.fromEntries(new Headers(init.headers)),
      body: JSON.parse(String(init.body)),
    });
    const step = steps[next++];
    if (step === undefined) throw new Error(`Unerwartete Anfrage Nr. ${next} an die API`);
    if (step instanceof Error) throw step;
    if (step.wait) await step.wait;
    return new Response(step.body === undefined ? null : JSON.stringify(step.body), {
      status: step.status,
      headers: { 'content-type': 'application/json', 'request-id': `req_test_${next}`, ...step.headers },
    });
  };
  return { fetchImpl, requests };
}

/** Fehlerantwort der API */
export const apiError = (/** @type {number} */ status, /** @type {Record<string, string>} */ headers = {}, type = 'error') => ({
  status,
  headers,
  body: { type: 'error', error: { type, message: `synthetischer Fehler ${status}` } },
});
