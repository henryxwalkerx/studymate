// Antworten beim Üben sicher zum Server bringen. Der Server bewertet jede Antwort, und die Seite
// zeigt das Ergebnis erst, wenn seine Bewertung da ist. Jede Antwort bekommt eine eigene Kennung
// (clientId). Scheitert das Senden am Netz oder an einer Störung des Servers (5xx), folgen weitere
// Versuche mit derselben Kennung: Der Server zählt eine Kennung nur einmal und schickt beim
// zweiten Mal dieselbe Bewertung, nochmals Senden schadet also nie. Bis zur endgültigen Antwort
// des Servers liegt die Antwort zusätzlich im Speicher des Browsers, damit ein Neuladen während
// eines Ausfalls sie nicht verliert (pending(), resend()).
// Ursprung ist createSaver aus Lernfluss (public/js/core.js): Dort ging, was nicht gespeichert
// werden konnte, mit dem nächsten Speichern mit. Hier steht jede Antwort für sich und verschmilzt
// nie mit einer anderen; offen ist höchstens eine, denn geübt wird Frage für Frage.
// Alles von aussen (fetch, Ablage, Warten, Zufall) kommt über deps: So läuft das Modul auch in Node.

/**
 * @typedef {object} PendingAnswer offene Antwort: gegeben, aber noch ohne endgültige Antwort des Servers
 * @property {string} roundId
 * @property {number} position Eintrag der Runde
 * @property {number | null} choice gewählte Option in angezeigter Reihenfolge (0–3); null: «I don't know»
 * @property {string} clientId Kennung genau dieser Antwort
 * @property {string} createdAt Zeitpunkt der Antwort (ISO)
 */

/** @typedef {Record<string, unknown>} JsonObject JSON-Objekt aus der Antwort des Servers */

/**
 * Ergebnis eines Sendens (status):
 * - ok: angekommen und bewertet (200, auch wenn dieselbe clientId schon früher ankam). result und
 *   round wie vom Server (AnswerResult und RoundView in server/practice/rounds.js).
 * - conflict: 409, error z. B. not_current (schon beantwortet, etwa in einem anderen Tab),
 *   round_finished, round_abandoned, item_removed (Frage eines gelöschten Arbeitsblatts) oder
 *   client_id_reused; 'unknown', wenn der Body unlesbar ist.
 *   round ist der aktuelle Stand, wenn der Server ihn mitschickt, sonst null.
 * - gone: 404, die Runde gibt es (für diese Person) nicht. unauthorized: 401, niemand angemeldet.
 * - invalid: 400 oder ein anderer Fehler im Aufruf (403, 405, 413, 415 …).
 * Diese fünf sind endgültig: Danach ist die Antwort nicht mehr offen und nicht mehr gespeichert.
 * - failed: Jeder Versuch scheiterte am Netz oder am Server. Die Antwort bleibt offen und
 *   gespeichert, für send() oder resend() später oder nach einem Neuladen.
 * @typedef {{ status: 'ok', result: JsonObject, round: JsonObject }
 *   | { status: 'conflict', error: string, round: JsonObject | null }
 *   | { status: 'gone' } | { status: 'unauthorized' } | { status: 'invalid' } | { status: 'failed' }} Outcome
 */

const DEFAULT_RETRY_DELAYS_MS = [500, 1_000, 2_000, 4_000, 8_000];
const DEFAULT_STORAGE_KEY = 'studymate-pending-answer';
/** Kennung einer Runde: nur Zeichen, die unverändert in den Pfad passen (der Server erzeugt 22) */
const ROUND_ID = /^[A-Za-z0-9_-]{1,64}$/;
/** wie der Server sie annimmt (server/api.js) */
const CLIENT_ID = /^[A-Za-z0-9-]{8,64}$/;

/**
 * @param {unknown} value
 * @returns {value is JsonObject}
 */
function isObject(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * @param {unknown} value
 * @returns {value is string}
 */
function isRoundId(value) {
  return typeof value === 'string' && ROUND_ID.test(value);
}

/**
 * @param {unknown} value
 * @returns {value is number}
 */
function isPosition(value) {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

/**
 * Option 0–3 oder null für «I don't know» (zählt als falsch); undefined gilt nicht
 * @param {unknown} value
 * @returns {value is number | null}
 */
function isChoice(value) {
  return value === null || (typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 3);
}

/**
 * @param {unknown} value
 * @returns {value is string}
 */
function isClientId(value) {
  return typeof value === 'string' && CLIENT_ID.test(value);
}

/**
 * Liest eine gespeicherte Antwort. Was nicht genau passt (kein JSON, falsche Typen), ist kaputt.
 * @param {string} text
 * @returns {PendingAnswer | null}
 */
function parsePendingAnswer(text) {
  /** @type {unknown} */
  let value;
  try {
    value = JSON.parse(text);
  } catch {
    return null;
  }
  if (!isObject(value)) return null;
  const { roundId, position, choice, clientId, createdAt } = value;
  if (!isRoundId(roundId) || !isPosition(position) || !isChoice(choice) || !isClientId(clientId)
    || typeof createdAt !== 'string' || Number.isNaN(Date.parse(createdAt))) return null;
  return { roundId, position, choice, clientId, createdAt };
}

/**
 * Status, bei denen ein späterer Versuch helfen kann: Störung des Servers (5xx, z. B. 503 beim
 * Start), Zeitüberschreitung (408) und zu viele Anfragen (429). Alle übrigen sind endgültig.
 * @param {number} status
 */
function isTransient(status) {
  return status >= 500 || status === 408 || status === 429;
}

/**
 * Body als JSON-Objekt; null, wenn er kein Objekt ist, kein JSON oder beim Lesen abbricht.
 * @param {Response} res
 * @returns {Promise<JsonObject | null>}
 */
async function readObject(res) {
  try {
    /** @type {unknown} */
    const value = await res.json();
    return isObject(value) ? value : null;
  } catch {
    return null;
  }
}

/**
 * Erzeugt den Sender für die Antworten einer Seite.
 * @param {object} deps
 * @param {typeof fetch} deps.fetch
 * @param {Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> | null} deps.storage z. B. localStorage; null oder
 *   werfender Zugriff: ohne Ablage (dann übersteht eine offene Antwort kein Neuladen). Schon das Lesen
 *   von localStorage kann werfen (gesperrte Website-Daten); der Aufrufer übergibt dann null.
 * @param {(ms: number) => Promise<void>} deps.sleep
 * @param {() => string} deps.randomUUID z. B. () => crypto.randomUUID() (crypto.randomUUID allein verliert sein this)
 * @param {number[]} [deps.retryDelaysMs] Wartezeiten vor dem 2., 3. … Versuch; Standard [500, 1000, 2000, 4000, 8000]
 * @param {string} [deps.storageKey] Standard 'studymate-pending-answer'
 */
export function createAnswerSender(deps) {
  // Einzeln herausnehmen: Als Methode von deps aufgerufen, würfe fetch im Browser («Illegal invocation»)
  const { fetch: request, sleep, randomUUID } = deps;
  const storage = deps.storage ?? null;
  const retryDelaysMs = [...(deps.retryDelaysMs ?? DEFAULT_RETRY_DELAYS_MS)];
  const storageKey = deps.storageKey ?? DEFAULT_STORAGE_KEY;

  /**
   * Offene Antwort dieser Seite. Sie gilt vor der Ablage, denn die kann fehlen, nicht gehen oder
   * inzwischen von einem anderen Tab stammen. Nach einem Neuladen kommt sie aus der Ablage.
   * @type {PendingAnswer | null}
   */
  let openAnswer = null;
  /**
   * Laufendes Senden: Weitere Aufrufe für dieselbe Antwort bekommen dasselbe Promise.
   * @type {{ clientId: string, promise: Promise<Outcome> } | null}
   */
  let sending = null;

  // Ablage: Jeder Zugriff kann werfen (privates Fenster, gesperrte Website-Daten, Speicher voll).
  // Ohne Ablage geht alles weiter, nur übersteht eine offene Antwort dann kein Neuladen.

  /** @returns {string | null} gespeicherter Text; null, wenn nichts da ist oder die Ablage nicht geht */
  function readText() {
    try {
      return storage ? storage.getItem(storageKey) : null;
    } catch {
      return null;
    }
  }

  /** @param {PendingAnswer} answer */
  function write(answer) {
    try {
      storage?.setItem(storageKey, JSON.stringify(answer));
    } catch {
      // weiter ohne Ablage
    }
  }

  function remove() {
    try {
      storage?.removeItem(storageKey);
    } catch {
      // weiter ohne Ablage
    }
  }

  /** Gespeicherte Antwort; was sich nicht lesen lässt, wird entfernt (wie keine Ablage) */
  function readStored() {
    const text = readText();
    if (text === null) return null;
    const answer = parsePendingAnswer(text);
    if (!answer) remove();
    return answer;
  }

  /** Offene Antwort: die dieser Seite, sonst die gespeicherte (z. B. von vor dem Neuladen) */
  function currentAnswer() {
    openAnswer ??= readStored();
    return openAnswer;
  }

  /**
   * Die Antwort ist erledigt (endgültiges Ergebnis) oder verworfen. Aus der Ablage verschwindet
   * sie nur, solange sie dort liegt: Alle Tabs teilen sich die Ablage, und ein anderer Tab oder ein
   * neueres send() nach discard() kann den Eintrag inzwischen ersetzt haben.
   * @param {PendingAnswer} answer
   */
  function forget(answer) {
    if (openAnswer?.clientId === answer.clientId) openAnswer = null;
    const text = readText();
    if (text === null) return;
    const stored = parsePendingAnswer(text);
    if (!stored || stored.clientId === answer.clientId) remove();
  }

  /**
   * Ein Versuch. null heisst: Ob die Antwort ankam, ist offen (Netzfehler, 5xx …), also nochmals.
   * @param {PendingAnswer} answer
   * @returns {Promise<Outcome | null>}
   */
  async function attempt({ roundId, position, choice, clientId }) {
    /** @type {Response} */
    let res;
    try {
      res = await request(`/api/practice/rounds/${roundId}/answers`, {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ position, choice, clientId }),
      });
    } catch {
      return null;
    }
    if (isTransient(res.status)) return null;
    if (res.ok) {
      // Angekommen heisst: Die Bewertung ist da. Eine 200 ohne sie stammt nicht von StudyMate (z. B.
      // Anmeldeseite eines WLANs nach einer Umleitung) oder brach beim Lesen ab. Ob die Antwort
      // ankam, ist dann offen: nochmals senden, der Server zählt sie trotzdem nur einmal.
      const body = await readObject(res);
      const result = body?.result;
      const round = body?.round;
      return isObject(result) && isObject(round) ? { status: 'ok', result, round } : null;
    }
    if (res.status === 409) {
      const body = await readObject(res);
      const error = body?.error;
      const round = body?.round;
      return { status: 'conflict', error: typeof error === 'string' ? error : 'unknown', round: isObject(round) ? round : null };
    }
    if (res.status === 404) return { status: 'gone' };
    if (res.status === 401) return { status: 'unauthorized' };
    return { status: 'invalid' };
  }

  /**
   * Sendet, bis der Server endgültig antwortet oder alle Versuche (1 + retryDelaysMs.length)
   * gescheitert sind, immer mit derselben clientId.
   * @param {PendingAnswer} answer
   * @returns {Promise<Outcome>}
   */
  async function sendUntilFinal(answer) {
    let outcome = await attempt(answer);
    for (const delay of retryDelaysMs) {
      if (outcome) break;
      await sleep(delay);
      // Inzwischen verworfen (discard()): nicht mehr senden
      if (openAnswer?.clientId !== answer.clientId) break;
      outcome = await attempt(answer);
    }
    if (!outcome) return { status: 'failed' };
    forget(answer);
    return outcome;
  }

  /**
   * Startet das Senden, ausser es läuft für diese Antwort schon: dann dasselbe Promise.
   * @param {PendingAnswer} answer
   * @returns {Promise<Outcome>}
   */
  function startSending(answer) {
    if (sending && sending.clientId === answer.clientId) return sending.promise;
    /** @type {Promise<Outcome>} */
    const promise = sendUntilFinal(answer).finally(() => {
      if (sending?.promise === promise) sending = null;
    });
    sending = { clientId: answer.clientId, promise };
    return promise;
  }

  return {
    /**
     * Sendet eine Antwort, bis der Server sie endgültig beantwortet oder alle Versuche scheitern.
     * Vor dem ersten Versuch wird sie gespeichert. Offen ist höchstens eine Antwort:
     * - Ist schon eine für dieselbe (roundId, position) offen (das Senden läuft noch, oder es
     *   endete mit «failed»), gilt diese: dieselbe clientId und die erste Wahl, choice wird dann
     *   nicht verwendet. Die erste Wahl kann schon angekommen sein, und der Server zählt ohnehin
     *   sie. Läuft das Senden noch, kommt dasselbe Promise zurück (kein doppeltes Senden, z. B.
     *   bei einem Doppelklick).
     * - Ist eine Antwort für eine ANDERE (roundId, position) offen, wirft send() sofort einen
     *   Error, statt sie zu ersetzen: zuerst resend() bis zu einem endgültigen Ergebnis oder
     *   discard(). Ungültige Argumente werfen sofort einen TypeError.
     * @param {{ roundId: string, position: number, choice: number | null }} answer choice null: «I don't know»
     * @returns {Promise<Outcome>}
     */
    send({ roundId, position, choice }) {
      if (!isRoundId(roundId) || !isPosition(position) || !isChoice(choice)) {
        throw new TypeError('Ungültige Antwort: roundId (A–Z, a–z, 0–9, _, -), position (ganze Zahl ab 0) und choice (0–3 oder null) prüfen');
      }
      const existing = currentAnswer();
      if (existing) {
        if (existing.roundId !== roundId || existing.position !== position) {
          throw new Error(`Eine andere Antwort ist noch offen (Runde ${existing.roundId}, Position ${existing.position}): `
            + 'zuerst resend() bis zu einem endgültigen Ergebnis oder discard()');
        }
        return startSending(existing);
      }
      const clientId = randomUUID();
      if (!isClientId(clientId)) throw new Error('randomUUID lieferte keine gültige Kennung (8–64 Zeichen: A–Z, a–z, 0–9, -)');
      const answer = { roundId, position, choice, clientId, createdAt: new Date().toISOString() };
      openAnswer = answer;
      write(answer);
      return startSending(answer);
    },

    /**
     * Offene Antwort (Kopie) oder null.
     * @returns {PendingAnswer | null}
     */
    pending() {
      const answer = currentAnswer();
      return answer && { ...answer };
    },

    /**
     * Sendet die offene Antwort nochmals mit derselben clientId, z. B. nach einem Neuladen oder
     * nach «failed». Läuft ihr Senden noch, kommt dasselbe Promise zurück.
     * @returns {Promise<Outcome | null>} null, wenn keine Antwort offen ist
     */
    resend() {
      const answer = currentAnswer();
      return answer ? startSending(answer) : Promise.resolve(null);
    },

    /**
     * Verwirft die offene Antwort (auf der Seite und in der Ablage). Ein laufendes Senden schickt
     * danach keinen weiteren Versuch mehr und endet mit «failed», ausser der Versuch, der schon
     * unterwegs ist, bringt ein endgültiges Ergebnis: Diese Anfrage kann noch ankommen und zählen.
     */
    discard() {
      const answer = currentAnswer();
      if (answer) forget(answer);
    },
  };
}
