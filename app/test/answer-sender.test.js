// Antwort-Warteschlange beim Üben (public/js/answer-sender.js): Jede gegebene Antwort kommt an.
// Ohne Browser und ohne Server: fetch ist ein Fake, der jeden Aufruf aufzeichnet und eine Folge
// von Antworten abspielt (oder wirft wie bei einem Netzfehler); die Ablage ist eine Map; sleep
// zeichnet nur die Wartezeiten auf und wartet nicht.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createAnswerSender } from '../public/js/answer-sender.js';

/** @typedef {import('../public/js/answer-sender.js').Outcome} Outcome */
/** @typedef {Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>} StorageLike */
/** @typedef {ReturnType<typeof createAnswerSender>} AnswerSender */

/**
 * Antwort des fetch-Fakes: 'network' wirft wie ein Netzfehler, sonst Status mit JSON-Body oder
 * mit Rohtext (text, z. B. eine HTML-Seite).
 * @typedef {'network' | { status: number, body?: unknown, text?: string }} Reply
 */

const KEY = 'studymate-pending-answer';
const ROUND = 'AbCdEfGhIjKlMnOpQrStUv';
const OTHER_ROUND = 'ZyXwVuTsRqPoNmLkJiHgFe';
const ROUND_VIEW = { id: ROUND, total: 10, answered: 4, correct: 3, finished: false };
const OK_BODY = { result: { position: 3, chosen: 2, correctChoice: 2, correct: true }, round: ROUND_VIEW };
const OK = { status: 200, body: OK_BODY };
const OK_OUTCOME = { status: 'ok', result: OK_BODY.result, round: ROUND_VIEW };
const ANSWER = { roundId: ROUND, position: 3, choice: 2 };
const ISO_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

/** Ablage wie localStorage, aus einer Map (map: zum Nachsehen im Test) */
function memoryStorage() {
  /** @type {Map<string, string>} */
  const map = new Map();
  return {
    map,
    /** @param {string} key */
    getItem: (key) => map.get(key) ?? null,
    /** @param {string} key @param {string} value */
    setItem: (key, value) => void map.set(key, value),
    /** @param {string} key */
    removeItem: (key) => void map.delete(key),
  };
}

/**
 * Kennungen wie von crypto.randomUUID, aber vorhersehbar: client-0001, client-0002 …
 * @param {string} [prefix]
 */
function ids(prefix = 'client') {
  let count = 0;
  return () => `${prefix}-${String(++count).padStart(4, '0')}`;
}

/**
 * @param {number} status
 * @param {unknown} body
 */
const jsonResponse = (status, body) => new Response(JSON.stringify(body), {
  status, headers: { 'Content-Type': 'application/json; charset=utf-8' },
});

/**
 * count Netzfehler hintereinander
 * @param {number} count
 * @returns {Reply[]}
 */
const networkErrors = (count) => Array(count).fill('network');

/**
 * Was gerade in der Ablage liegt (eine werfende Ablage zählt als leer)
 * @param {StorageLike | null} storage
 */
function peek(storage) {
  try {
    return storage?.getItem(KEY) ?? null;
  } catch {
    return null;
  }
}

/**
 * Sender mit Fakes. fetch antwortet der Reihe nach mit replies (die letzte wiederholt sich) und
 * zeichnet jeden Aufruf auf, samt dem, was in dem Moment in der Ablage lag.
 * @param {Reply[]} replies
 * @param {object} [options]
 * @param {StorageLike | null} [options.storage] Standard: eine neue, leere Ablage
 * @param {string} [options.idPrefix] für die Kennungen dieser Instanz
 * @param {(sender: AnswerSender) => void} [options.onSleep] bei jedem Warten
 * @param {number[]} [options.retryDelaysMs]
 * @param {string} [options.storageKey]
 */
function setup(replies, { storage = memoryStorage(), idPrefix, onSleep, retryDelaysMs, storageKey } = {}) {
  /** @type {Array<{ url: string, init: RequestInit, body: { position: number, choice: number | null, clientId: string }, stored: string | null }>} */
  const calls = [];
  /** @type {number[]} */
  const waits = [];
  /** @type {typeof fetch} */
  const fakeFetch = async (input, init = {}) => {
    calls.push({ url: String(input), init, body: JSON.parse(String(init.body)), stored: peek(storage) });
    const reply = replies[Math.min(calls.length, replies.length) - 1];
    if (reply === 'network') throw new TypeError('Failed to fetch');
    if (reply.text !== undefined) {
      return new Response(reply.text, { status: reply.status, headers: { 'Content-Type': 'text/html; charset=utf-8' } });
    }
    return jsonResponse(reply.status, reply.body ?? {});
  };
  /** @type {AnswerSender} */
  const sender = createAnswerSender({
    fetch: fakeFetch,
    storage,
    sleep: async (ms) => {
      waits.push(ms);
      onSleep?.(sender);
    },
    randomUUID: ids(idPrefix),
    retryDelaysMs,
    storageKey,
  });
  return { sender, calls, waits };
}

/**
 * fetch, das erst antwortet, wenn der Test es sagt (reply(index, response)).
 * @returns {{ fetch: typeof fetch, bodies: Array<Record<string, unknown>>, reply: (index: number, res: Response) => void }}
 */
function heldFetch() {
  /** @type {Array<Record<string, unknown>>} */
  const bodies = [];
  /** @type {Array<(res: Response) => void>} */
  const waiting = [];
  return {
    fetch: (_input, init) => {
      bodies.push(JSON.parse(String(init?.body)));
      return new Promise((resolve) => {
        waiting.push(resolve);
      });
    },
    bodies,
    reply: (index, res) => waiting[index](res),
  };
}

test('200 beim ersten Versuch: ok mit der Bewertung, Anfrage wie vereinbart, vorher gespeichert, danach Ablage leer', async () => {
  const storage = memoryStorage();
  const { sender, calls, waits } = setup([OK], { storage });
  const before = Date.now();
  assert.deepEqual(await sender.send(ANSWER), OK_OUTCOME);

  assert.equal(calls.length, 1);
  const [call] = calls;
  assert.equal(call.url, `/api/practice/rounds/${ROUND}/answers`);
  assert.equal(call.init.method, 'POST');
  assert.equal(call.init.credentials, 'same-origin');
  assert.deepEqual(call.init.headers, { 'Content-Type': 'application/json' });
  assert.deepEqual(call.body, { position: 3, choice: 2, clientId: 'client-0001' });
  // Schon vor dem ersten Versuch gespeichert: Ein Neuladen während des Sendens verliert nichts
  const stored = JSON.parse(call.stored ?? 'null');
  assert.deepEqual(stored, { ...ANSWER, clientId: 'client-0001', createdAt: stored.createdAt });
  assert.match(stored.createdAt, ISO_TIME);
  assert.ok(Date.parse(stored.createdAt) >= before && Date.parse(stored.createdAt) <= Date.now());

  assert.deepEqual(waits, []);
  assert.equal(storage.map.size, 0, 'Ablage leer');
  assert.equal(sender.pending(), null);
});

test('«I don\'t know» (choice null): gesendet und gespeichert als null, übersteht ein Neuladen', async () => {
  const storage = memoryStorage();
  const dontKnow = { ...ANSWER, choice: null };
  const first = setup(networkErrors(6), { storage, retryDelaysMs: [] });
  assert.deepEqual(await first.sender.send(dontKnow), { status: 'failed' });
  assert.deepEqual(first.calls[0].body, { position: 3, choice: null, clientId: 'client-0001' });
  assert.equal(JSON.parse(peek(storage) ?? 'null').choice, null);

  // Neuladen: dieselbe Antwort mit null, nicht etwa als Option 0
  const second = setup([OK], { storage, idPrefix: 'neu' });
  assert.deepEqual(second.sender.pending(), { ...dontKnow, clientId: 'client-0001', createdAt: second.sender.pending()?.createdAt });
  assert.deepEqual(await second.sender.resend(), OK_OUTCOME);
  assert.deepEqual(second.calls[0].body, { position: 3, choice: null, clientId: 'client-0001' });
  assert.equal(storage.map.size, 0);
});

test('Netzfehler, dann 200: zwei Versuche mit derselben clientId, dazwischen 500 ms', async () => {
  const { sender, calls, waits } = setup(['network', OK]);
  assert.deepEqual(await sender.send(ANSWER), OK_OUTCOME);
  assert.deepEqual(calls.map((call) => call.body.clientId), ['client-0001', 'client-0001']);
  assert.deepEqual(waits, [500]);
  assert.equal(sender.pending(), null);
});

test('503, 502, dann 200: drei Versuche mit derselben clientId', async () => {
  const { sender, calls, waits } = setup([{ status: 503, text: 'StudyMate startet gerade.' }, { status: 502, body: {} }, OK]);
  assert.deepEqual(await sender.send(ANSWER), OK_OUTCOME);
  assert.deepEqual(calls.map((call) => call.body), Array(3).fill({ position: 3, choice: 2, clientId: 'client-0001' }));
  assert.deepEqual(waits, [500, 1000]);
});

test('Immer Netzfehler: failed nach 6 Versuchen mit den vorgegebenen Wartezeiten, die Antwort bleibt gespeichert', async () => {
  const storage = memoryStorage();
  const { sender, calls, waits } = setup(['network'], { storage });
  assert.deepEqual(await sender.send(ANSWER), { status: 'failed' });
  assert.equal(calls.length, 6);
  assert.ok(calls.every((call) => call.body.clientId === 'client-0001'));
  assert.deepEqual(waits, [500, 1000, 2000, 4000, 8000]);
  const stored = JSON.parse(storage.map.get(KEY) ?? 'null');
  assert.equal(stored.clientId, 'client-0001');
  assert.deepEqual(sender.pending(), stored);
  // pending() gibt eine Kopie
  const copy = /** @type {NonNullable<ReturnType<AnswerSender['pending']>>} */ (sender.pending());
  copy.choice = 0;
  assert.equal(sender.pending()?.choice, 2);
});

test('Eigene Wartezeiten und eigener Schlüssel für die Ablage', async () => {
  const storage = memoryStorage();
  const { sender, calls, waits } = setup(['network'], { storage, retryDelaysMs: [10, 20], storageKey: 'test-answer' });
  assert.deepEqual(await sender.send(ANSWER), { status: 'failed' });
  assert.equal(calls.length, 3);
  assert.deepEqual(waits, [10, 20]);
  assert.deepEqual([...storage.map.keys()], ['test-answer']);
});

test('Neuladen: Eine neue Instanz mit derselben Ablage zeigt die offene Antwort und sendet sie mit derselben clientId', async () => {
  const storage = memoryStorage();
  const firstPage = setup(['network'], { storage });
  assert.equal((await firstPage.sender.send(ANSWER)).status, 'failed');
  const stored = JSON.parse(storage.map.get(KEY) ?? 'null');

  // Eigene Kennungen (reload-…): Eine neue Kennung fiele sofort auf
  const reloaded = setup([OK], { storage, idPrefix: 'reload' });
  assert.deepEqual(reloaded.sender.pending(), stored);
  assert.deepEqual(await reloaded.sender.resend(), OK_OUTCOME);
  assert.equal(reloaded.calls.length, 1);
  assert.equal(reloaded.calls[0].url, `/api/practice/rounds/${ROUND}/answers`);
  assert.deepEqual(reloaded.calls[0].body, { position: 3, choice: 2, clientId: 'client-0001' });
  assert.equal(storage.map.size, 0);
  assert.equal(reloaded.sender.pending(), null);
  assert.equal(await reloaded.sender.resend(), null, 'nichts mehr offen');
  assert.equal(reloaded.calls.length, 1);

  const empty = setup([OK]);
  assert.equal(await empty.sender.resend(), null, 'ohne Ablage nichts zu senden');
  assert.equal(empty.calls.length, 0);
});

test('Neuladen, und die Antwort kam vor dem Ausfall doch an: dieselbe clientId ergibt dieselbe Bewertung', async () => {
  const storage = memoryStorage();
  // Erster Versuch kam beim Server an, nur die Antwort ging verloren; danach Ausfall
  assert.equal((await setup(['network'], { storage }).sender.send(ANSWER)).status, 'failed');
  // Der Server antwortet auf die bekannte clientId mit 200 und derselben Bewertung
  const reloaded = setup([OK], { storage, idPrefix: 'reload' });
  assert.deepEqual(await reloaded.sender.send(ANSWER), OK_OUTCOME, 'erneuter Klick nach dem Neuladen');
  assert.equal(reloaded.calls[0].body.clientId, 'client-0001');
  assert.equal(storage.map.size, 0);
});

test('Endgültig: 409 → conflict (mit Stand, sonst null), 404 → gone, 401 → unauthorized, 400 → invalid; kein weiterer Versuch, Ablage leer', async () => {
  /** @type {Array<[Reply, Outcome]>} */
  const cases = [
    [{ status: 409, body: { error: 'not_current', round: ROUND_VIEW } }, { status: 'conflict', error: 'not_current', round: ROUND_VIEW }],
    [{ status: 409, body: { error: 'round_finished', round: ROUND_VIEW } }, { status: 'conflict', error: 'round_finished', round: ROUND_VIEW }],
    [{ status: 409, body: { error: 'client_id_reused' } }, { status: 'conflict', error: 'client_id_reused', round: null }],
    [{ status: 404, body: { error: 'round_not_found' } }, { status: 'gone' }],
    [{ status: 401, body: { error: 'not_signed_in' } }, { status: 'unauthorized' }],
    [{ status: 400, body: { error: 'invalid_body' } }, { status: 'invalid' }],
  ];
  for (const [reply, expected] of cases) {
    const storage = memoryStorage();
    const { sender, calls, waits } = setup([reply, OK], { storage });
    const label = JSON.stringify(reply);
    assert.deepEqual(await sender.send(ANSWER), expected, label);
    assert.equal(calls.length, 1, `${label}: kein zweiter Versuch`);
    assert.deepEqual(waits, [], label);
    assert.equal(storage.map.size, 0, `${label}: Ablage leer`);
    assert.equal(sender.pending(), null, label);
  }
});

test('Andere Status: 408, 429 und 5xx sind vorübergehend (nochmals), alle übrigen endgültig (invalid)', async () => {
  for (const status of [500, 502, 503, 504, 408, 429]) {
    const { sender, calls } = setup([{ status, body: { error: 'x' } }, OK]);
    assert.deepEqual(await sender.send(ANSWER), OK_OUTCOME, `${status}`);
    assert.equal(calls.length, 2, `${status}`);
  }
  for (const status of [403, 405, 413, 415, 422]) {
    const storage = memoryStorage();
    const { sender, calls } = setup([{ status, body: { error: 'x' } }, OK], { storage });
    assert.deepEqual(await sender.send(ANSWER), { status: 'invalid' }, `${status}`);
    assert.equal(calls.length, 1, `${status}`);
    assert.equal(storage.map.size, 0, `${status}`);
  }
});

test('Nochmals send() für dieselbe Frage nach failed: dieselbe clientId, und die erste Wahl gilt', async () => {
  const storage = memoryStorage();
  const { sender, calls } = setup([...networkErrors(6), OK], { storage });
  assert.equal((await sender.send(ANSWER)).status, 'failed');
  // Erneuter Klick, diesmal auf eine andere Option: Die erste Wahl kann schon angekommen sein
  assert.deepEqual(await sender.send({ ...ANSWER, choice: 0 }), OK_OUTCOME);
  assert.equal(calls.length, 7);
  assert.deepEqual(calls[6].body, { position: 3, choice: 2, clientId: 'client-0001' });
  assert.equal(storage.map.size, 0);
  assert.equal(sender.pending(), null);
});

test('send() für eine andere Frage, solange eine Antwort offen ist: wirft, die offene bleibt unverändert', async () => {
  const storage = memoryStorage();
  const { sender, calls } = setup(['network'], { storage });
  assert.equal((await sender.send(ANSWER)).status, 'failed');
  const stored = storage.map.get(KEY);
  assert.throws(() => sender.send({ ...ANSWER, position: 4 }), /noch offen/);
  assert.throws(() => sender.send({ ...ANSWER, roundId: OTHER_ROUND }), /noch offen/);
  assert.equal(storage.map.get(KEY), stored);
  assert.equal(calls.length, 6, 'nichts weiter gesendet');

  // Nach einem Neuladen ebenso
  const reloaded = setup([OK], { storage, idPrefix: 'reload' });
  assert.throws(() => reloaded.sender.send({ ...ANSWER, position: 4 }), /noch offen/);
  assert.equal(reloaded.calls.length, 0);
  assert.equal(storage.map.get(KEY), stored);
});

test('Zwei gleichzeitige send() für dieselbe Antwort: ein einziger Aufruf, dasselbe Promise, dasselbe Ergebnis', async () => {
  const server = heldFetch();
  const storage = memoryStorage();
  const sender = createAnswerSender({ fetch: server.fetch, storage, sleep: async () => {}, randomUUID: ids() });
  const first = sender.send(ANSWER);
  const second = sender.send(ANSWER);
  assert.equal(second, first, 'dasselbe Promise');
  assert.equal(sender.send({ ...ANSWER, choice: 1 }), first, 'Doppelklick auf eine andere Option: die erste Wahl gilt');
  assert.equal(sender.resend(), first, 'resend() während des Sendens');
  assert.throws(() => sender.send({ ...ANSWER, position: 4 }), /noch offen/);
  assert.equal(server.bodies.length, 1);

  server.reply(0, jsonResponse(200, OK_BODY));
  const [a, b] = await Promise.all([first, second]);
  assert.deepEqual(a, OK_OUTCOME);
  assert.equal(b, a, 'dasselbe Ergebnis');
  assert.deepEqual(server.bodies, [{ position: 3, choice: 2, clientId: 'client-0001' }]);
  assert.equal(storage.map.size, 0);
});

test('Ohne nutzbare Ablage (null, werfend, voll) funktioniert alles, nur ohne Neuladen', async () => {
  /** @param {string} name */
  const refuse = (name) => () => {
    throw new DOMException('Zugriff verweigert', name);
  };
  /** @type {Array<[string, StorageLike | null]>} */
  const variants = [
    ['null', null],
    ['wirft bei jedem Aufruf', { getItem: refuse('SecurityError'), setItem: refuse('SecurityError'), removeItem: refuse('SecurityError') }],
    ['wirft schon beim Zugriff auf die Methoden', /** @type {StorageLike} */ (new Proxy({}, { get: refuse('SecurityError') }))],
    ['voll: nur Schreiben wirft', { ...memoryStorage(), setItem: refuse('QuotaExceededError') }],
  ];
  for (const [label, storage] of variants) {
    const { sender, calls } = setup([...networkErrors(6), OK], { storage });
    assert.deepEqual(await sender.send(ANSWER), { status: 'failed' }, label);
    // Die offene Antwort lebt im Speicher der Seite weiter
    assert.equal(sender.pending()?.clientId, 'client-0001', label);
    assert.throws(() => sender.send({ ...ANSWER, position: 4 }), /noch offen/, label);
    assert.deepEqual(await sender.send(ANSWER), OK_OUTCOME, label);
    assert.ok(calls.every((call) => call.body.clientId === 'client-0001'), label);
    assert.equal(sender.pending(), null, label);
    assert.equal(await sender.resend(), null, label);
    sender.discard();
  }
});

test('Kaputte Ablage (kein JSON, falsche Felder): pending() null und Eintrag entfernt', async () => {
  const valid = { ...ANSWER, clientId: 'client-0001', createdAt: '2026-10-29T08:15:00.000Z' };
  const broken = [
    '{kein json', '', 'null', '42', '"text"', '[]',
    JSON.stringify({ ...valid, roundId: 7 }),
    JSON.stringify({ ...valid, roundId: '../../api/x' }),
    JSON.stringify({ ...valid, position: -1 }),
    JSON.stringify({ ...valid, position: 1.5 }),
    JSON.stringify({ ...valid, position: '3' }),
    JSON.stringify({ ...valid, choice: 4 }),
    JSON.stringify({ ...valid, choice: '2' }),
    JSON.stringify({ ...valid, choice: undefined }),
    JSON.stringify({ ...valid, clientId: 'kurz' }),
    JSON.stringify({ ...valid, clientId: 'mit leerzeichen' }),
    JSON.stringify({ ...valid, createdAt: 'gestern' }),
    JSON.stringify(ANSWER),
  ];
  for (const text of broken) {
    const storage = memoryStorage();
    storage.setItem(KEY, text);
    const { sender } = setup([OK], { storage });
    assert.equal(sender.pending(), null, text);
    assert.equal(storage.map.has(KEY), false, `${text}: entfernt`);
  }

  // resend() mit kaputter Ablage: nichts zu senden; send() geht trotzdem
  const storage = memoryStorage();
  storage.setItem(KEY, '{kein json');
  const { sender, calls } = setup([OK], { storage });
  assert.equal(await sender.resend(), null);
  assert.equal(calls.length, 0);
  storage.setItem(KEY, '{kein json');
  assert.deepEqual(await sender.send(ANSWER), OK_OUTCOME);
  assert.equal(storage.map.size, 0);

  // Gegenprobe: Eine gültige wird gelesen, unbekannte Felder fallen weg
  const good = memoryStorage();
  good.setItem(KEY, JSON.stringify({ ...valid, extra: true }));
  assert.deepEqual(setup([OK], { storage: good }).sender.pending(), valid);
});

test('200 ohne lesbare Bewertung (z. B. Anmeldeseite eines WLANs) gilt nicht als angekommen: nochmals mit derselben clientId', async () => {
  // Entscheidung: nicht «ok mit result/round null». Eine solche 200 stammt nicht von StudyMate,
  // ob die Antwort ankam, ist offen; nochmals senden ist sicher, der Server ist idempotent.
  const portal = { status: 200, text: '<!doctype html><title>WLAN-Anmeldung</title>' };
  const { sender, calls, waits } = setup([portal, { status: 200, body: { ok: true } }, { status: 200, body: [] }, OK]);
  assert.deepEqual(await sender.send(ANSWER), OK_OUTCOME);
  assert.deepEqual(calls.map((call) => call.body.clientId), Array(4).fill('client-0001'));
  assert.deepEqual(waits, [500, 1000, 2000]);

  // Bleibt es dabei: failed, und die Antwort bleibt gespeichert
  const storage = memoryStorage();
  const stuck = setup([portal], { storage });
  assert.deepEqual(await stuck.sender.send(ANSWER), { status: 'failed' });
  assert.equal(stuck.calls.length, 6);
  assert.equal(JSON.parse(storage.map.get(KEY) ?? 'null')?.clientId, 'client-0001');
});

test('409 ohne lesbaren Body: conflict mit error unknown und round null', async () => {
  for (const reply of [{ status: 409, text: 'Conflict' }, { status: 409, body: { error: 42, round: [] } }, { status: 409, body: null }]) {
    const { sender, calls } = setup([reply, OK]);
    assert.deepEqual(await sender.send(ANSWER), { status: 'conflict', error: 'unknown', round: null }, JSON.stringify(reply));
    assert.equal(calls.length, 1);
  }
});

test('discard(): verwirft die offene Antwort; danach geht eine andere Frage mit neuer clientId', async () => {
  const storage = memoryStorage();
  const { sender, calls } = setup([...networkErrors(6), OK], { storage });
  assert.equal((await sender.send(ANSWER)).status, 'failed');
  sender.discard();
  assert.equal(sender.pending(), null);
  assert.equal(storage.map.size, 0);
  assert.deepEqual(await sender.send({ ...ANSWER, position: 4, choice: 1 }), OK_OUTCOME);
  assert.deepEqual(calls[6].body, { position: 4, choice: 1, clientId: 'client-0002' });
  sender.discard();
  assert.equal(sender.pending(), null, 'nichts offen: nichts zu tun');
});

test('discard() während des Wartens: kein weiterer Versuch', async () => {
  const storage = memoryStorage();
  const { sender, calls, waits } = setup(['network', OK], { storage, onSleep: (current) => current.discard() });
  assert.deepEqual(await sender.send(ANSWER), { status: 'failed' });
  assert.equal(calls.length, 1);
  assert.deepEqual(waits, [500]);
  assert.equal(storage.map.size, 0);
  assert.equal(sender.pending(), null);
});

test('discard() während des Sendens: Die neue Antwort bleibt gespeichert, auch wenn die alte noch ankommt', async () => {
  const server = heldFetch();
  const storage = memoryStorage();
  const sender = createAnswerSender({ fetch: server.fetch, storage, sleep: async () => {}, randomUUID: ids() });
  const first = sender.send(ANSWER);
  sender.discard();
  assert.equal(storage.map.size, 0);
  const second = sender.send({ ...ANSWER, choice: 1 });
  assert.notEqual(second, first);
  assert.deepEqual(server.bodies.map((body) => body.clientId), ['client-0001', 'client-0002']);

  // Die verworfene Anfrage war schon unterwegs und kommt an: Sie löscht die neue nicht
  server.reply(0, jsonResponse(200, OK_BODY));
  assert.deepEqual(await first, OK_OUTCOME);
  assert.equal(JSON.parse(storage.map.get(KEY) ?? 'null')?.clientId, 'client-0002');
  assert.equal(sender.pending()?.clientId, 'client-0002');

  server.reply(1, jsonResponse(409, { error: 'not_current', round: ROUND_VIEW }));
  assert.deepEqual(await second, { status: 'conflict', error: 'not_current', round: ROUND_VIEW });
  assert.equal(storage.map.size, 0);
});

test('Gelöscht wird nur der eigene Eintrag: Hat ein anderer Tab inzwischen eine Antwort abgelegt, bleibt sie', async () => {
  const storage = memoryStorage();
  const otherTab = { roundId: OTHER_ROUND, position: 0, choice: 1, clientId: 'other-tab-0001', createdAt: '2026-10-29T10:00:00.000Z' };
  /** @type {typeof fetch} */
  const fetchWhileOtherTabAnswers = async () => {
    storage.setItem(KEY, JSON.stringify(otherTab));
    return jsonResponse(200, OK_BODY);
  };
  const sender = createAnswerSender({ fetch: fetchWhileOtherTabAnswers, storage, sleep: async () => {}, randomUUID: ids() });
  assert.deepEqual(await sender.send(ANSWER), OK_OUTCOME);
  assert.deepEqual(JSON.parse(storage.map.get(KEY) ?? 'null'), otherTab);
  // Alle Tabs teilen die Ablage: Die Antwort des anderen Tabs ist jetzt die offene
  assert.deepEqual(sender.pending(), otherTab);
});

test('fetch wird ohne this aufgerufen (als Methode von deps hiesse es im Browser «Illegal invocation»)', async () => {
  /** @this {unknown} */
  async function browserLikeFetch() {
    if (this !== undefined && this !== globalThis) throw new TypeError('Illegal invocation');
    return jsonResponse(200, OK_BODY);
  }
  const sender = createAnswerSender({ fetch: browserLikeFetch, storage: null, sleep: async () => {}, randomUUID: ids() });
  assert.deepEqual(await sender.send(ANSWER), OK_OUTCOME);
});

test('Ungültige Antwort wirft sofort einen TypeError: nichts gespeichert, nichts gesendet', () => {
  const storage = memoryStorage();
  const { sender, calls } = setup([OK], { storage });
  const wrong = [
    { ...ANSWER, roundId: '../../api' },
    { ...ANSWER, roundId: '' },
    { ...ANSWER, roundId: undefined },
    { ...ANSWER, position: -1 },
    { ...ANSWER, position: 1.5 },
    { ...ANSWER, position: '3' },
    { ...ANSWER, choice: 4 },
    { ...ANSWER, choice: -1 },
    { ...ANSWER, choice: Number.NaN },
    { ...ANSWER, choice: '2' },
    { ...ANSWER, choice: undefined },
  ];
  for (const answer of wrong) {
    assert.throws(() => sender.send(/** @type {any} */ (answer)), TypeError, JSON.stringify(answer));
  }
  assert.equal(calls.length, 0);
  assert.equal(storage.map.size, 0);
  assert.equal(sender.pending(), null);

  // Eine Kennung, die der Server ablehnen würde, wird gar nicht erst verwendet
  const badIds = createAnswerSender({ fetch: async () => jsonResponse(200, OK_BODY), storage, sleep: async () => {}, randomUUID: () => 'x' });
  assert.throws(() => badIds.send(ANSWER), /Kennung/);
  assert.equal(storage.map.size, 0);
});
