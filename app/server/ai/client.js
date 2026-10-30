// KI-Aufrufe über die Claude API (offizielles SDK @anthropic-ai/sdk). Ein Aufruf liefert eine
// strukturierte Antwort (JSON nach einem zod-Schema), die hier selbst geprüft wird:
// - zuerst der Stop-Grund: «refusal» (abgelehnt) und «max_tokens» (abgeschnitten) sind Fehler,
// - dann JSON und Schema; was nicht passt, ist «invalid_output».
// Höchstens MAX_PARALLEL Aufrufe gleichzeitig. Das SDK wiederholt 429, 5xx und Netzfehler selbst
// (mit Wartezeit); bleibt es dabei, meldet der Fehler, ob ein späterer Versuch sinnvoll ist.
// Lehnt das Modell aus Sicherheitsgründen ab, versucht die API es serverseitig mit einem anderen
// Modell (fallbacks: "default"). Je Aufruf zurück: Modell, Tokens, geschätzte Kosten, Dauer.
// Ohne API-Key gibt es keinen Client: Die Oberfläche sagt dann ehrlich, dass die KI fehlt.
import Anthropic from '@anthropic-ai/sdk';
import { betaZodOutputFormat } from '@anthropic-ai/sdk/helpers/beta/zod';

export const MODEL = 'claude-opus-5-5';
/** Standard laut Plan (F7); Claude Opus 5.5 hat medium auch als eigenen Standard */
export const EFFORT = 'medium';
const MAX_TOKENS = 16_000;
const MAX_PARALLEL = 2;
const FALLBACK_BETA = 'server-side-fallback-2026-07-01';

/** USD pro Million Token (Anthropic, Stand Oktober 2026); Cache-Schreiben = 1,25 × Eingabe */
const PRICES = {
  'claude-opus-5-5': { input: 4, output: 20, cacheRead: 0.2, cacheWrite: 5 },
  'claude-opus-5': { input: 5, output: 25, cacheRead: 0.5, cacheWrite: 6.25 },
  'claude-opus-4-8': { input: 5, output: 25, cacheRead: 0.5, cacheWrite: 6.25 },
};
/** Unbekanntes Modell (z. B. ein neues Fallback-Modell): lieber zu hoch als zu tief schätzen */
const UNKNOWN_PRICE = { input: 10, output: 50, cacheRead: 1, cacheWrite: 12.5 };

/**
 * @typedef {'refusal' | 'max_tokens' | 'invalid_output' | 'rate_limited' | 'unavailable' | 'rejected'} AiErrorCode
 *   rate_limited und unavailable: später erneut versuchen; die anderen: nicht von selbst wiederholen
 */

/**
 * @typedef {object} CallMeta
 * @property {string} model Modell, das geantwortet hat (bei einem Fallback ein anderes)
 * @property {string | null} stopReason
 * @property {{ input: number, output: number, cacheRead: number, cacheWrite: number }} tokens
 * @property {number} costUsd Schätzung nach PRICES
 * @property {number} durationMs
 */

export class AiError extends Error {
  /**
   * @param {AiErrorCode} code
   * @param {Partial<CallMeta>} [meta]
   * @param {number} [retryAfterMs] bei rate_limited: Wartezeit laut API
   */
  constructor(code, meta = {}, retryAfterMs) {
    super(code);
    this.code = code;
    this.meta = meta;
    this.retryAfterMs = retryAfterMs;
  }

  get retryable() {
    return this.code === 'rate_limited' || this.code === 'unavailable';
  }
}

/**
 * @param {string} model
 * @param {CallMeta['tokens']} tokens
 */
export function estimateCost(model, tokens) {
  const price = PRICES[/** @type {keyof typeof PRICES} */ (model)] ?? UNKNOWN_PRICE;
  return (tokens.input * price.input + tokens.output * price.output + tokens.cacheRead * price.cacheRead
    + tokens.cacheWrite * price.cacheWrite) / 1_000_000;
}

/**
 * Reserve fürs Tagesbudget, bevor ein Aufruf läuft: zwei Versuche (abgelehnt, dann ein
 * Fallback-Modell) mit voller Ausgabe zum teuersten bekannten Preis, Eingabe grob nach Zeichen.
 * Ein unbekanntes, teureres Fallback-Modell kann darüber liegen; die echten Kosten ersetzen die
 * Reserve nach dem Aufruf.
 * @param {number} inputChars
 */
export function worstCaseCost(inputChars) {
  const price = Object.values(PRICES).reduce((max, item) => (item.output > max.output ? item : max));
  return (2 * (Math.ceil(inputChars / 2) * price.input + MAX_TOKENS * price.output)) / 1_000_000;
}

/**
 * Tokens und Kosten einer Antwort. Mit Fallback stehen alle Versuche in usage.iterations (auch
 * der abgelehnte, der bezahlt wird); sonst gilt usage selbst.
 * @param {any} response
 */
function usageOf(response) {
  const usage = response.usage ?? {};
  const attempts = Array.isArray(usage.iterations)
    ? usage.iterations.filter((/** @type {any} */ item) => item?.type === 'message' || item?.type === 'fallback_message')
    : [];
  const list = attempts.length > 0 ? attempts : [{ ...usage, model: response.model }];
  const tokens = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
  let costUsd = 0;
  for (const item of list) {
    const part = {
      input: item.input_tokens ?? 0,
      output: item.output_tokens ?? 0,
      cacheRead: item.cache_read_input_tokens ?? 0,
      cacheWrite: item.cache_creation_input_tokens ?? 0,
    };
    tokens.input += part.input;
    tokens.output += part.output;
    tokens.cacheRead += part.cacheRead;
    tokens.cacheWrite += part.cacheWrite;
    costUsd += estimateCost(String(item.model ?? MODEL), part);
  }
  return { tokens, costUsd };
}

/** Einfache Warteschlange für höchstens n gleichzeitige Aufrufe */
function slots(/** @type {number} */ n) {
  let free = n;
  /** @type {Array<() => void>} */
  const waiting = [];
  return {
    async acquire() {
      if (free > 0) {
        free--;
        return;
      }
      await new Promise((resolve) => {
        waiting.push(() => resolve(undefined));
      });
    },
    release() {
      const next = waiting.shift();
      if (next) next();
      else free++;
    },
  };
}

/**
 * Fehler des SDK in einen eigenen Fehler übersetzen (typisierte Klassen, keine Textvergleiche).
 * @param {unknown} error
 * @returns {AiError}
 */
function fromSdkError(error) {
  if (error instanceof Anthropic.RateLimitError) {
    const header = Number(error.headers?.get('retry-after'));
    return new AiError('rate_limited', {}, Number.isFinite(header) && header > 0 ? header * 1000 : undefined);
  }
  if (error instanceof Anthropic.InternalServerError || error instanceof Anthropic.APIConnectionError) return new AiError('unavailable');
  if (error instanceof Anthropic.APIError && (error.status === 529 || error.status === 503)) return new AiError('unavailable');
  // 400, 401, 403, 404 …: Ein neuer Versuch ändert nichts (falscher Key, Modell, Parameter).
  // Ins Log: Status, Fehlerart und Request-ID (ohne Inhalte), damit es jemand beheben kann
  if (error instanceof Anthropic.APIError) {
    const type = /** @type {any} */ (error.error)?.error?.type ?? 'unknown';
    console.error(`Claude API lehnt ab: Status ${error.status}, ${String(type)}, Request ${String(error.requestID ?? '-')}`);
    return new AiError('rejected');
  }
  throw error;
}

/**
 * @typedef {object} Ai
 * @property {<T>(request: { system: string, content: string | Array<Record<string, unknown>>, schema: import('zod').ZodType<T> }) =>
 *   Promise<CallMeta & { data: T }>} generate
 */

/**
 * @param {object} options
 * @param {string} options.apiKey
 * @param {typeof globalThis.fetch} [options.fetchImpl] für Tests mit aufgezeichneten Antworten
 * @param {number} [options.maxRetries]
 * @returns {Ai}
 */
export function createAi({ apiKey, fetchImpl, maxRetries = 3 }) {
  const client = new Anthropic({ apiKey, maxRetries, ...(fetchImpl ? { fetch: fetchImpl } : {}) });
  const limit = slots(MAX_PARALLEL);

  return {
    async generate({ system, content, schema }) {
      await limit.acquire();
      const started = Date.now();
      try {
        const format = betaZodOutputFormat(schema);
        let response;
        try {
          response = await client.beta.messages.create({
            model: MODEL,
            max_tokens: MAX_TOKENS,
            betas: [FALLBACK_BETA],
            fallbacks: 'default',
            output_config: { effort: EFFORT, format },
            // Der Systemtext (Regeln und Modulkontext) ist für alle Ziele eines Moduls gleich: Cache
            system: [{ type: 'text', text: system, cache_control: { type: 'ephemeral' } }],
            messages: [{ role: 'user', content: /** @type {any} */ (content) }],
          });
        } catch (error) {
          throw fromSdkError(error);
        }
        const { tokens, costUsd } = usageOf(response);
        /** @type {CallMeta} */
        const meta = {
          model: String(response.model),
          stopReason: response.stop_reason ?? null,
          tokens,
          costUsd,
          durationMs: Date.now() - started,
        };
        if (response.stop_reason === 'refusal') throw new AiError('refusal', meta);
        if (response.stop_reason === 'max_tokens') throw new AiError('max_tokens', meta);
        const text = response.content.filter((block) => block.type === 'text').map((block) => /** @type {{ text: string }} */ (block).text).join('');
        let data;
        try {
          data = format.parse(text);
        } catch {
          throw new AiError('invalid_output', meta);
        }
        return { ...meta, data };
      } finally {
        limit.release();
      }
    },
  };
}
