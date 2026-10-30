// Lange Arbeiten (KI-Aufgaben eines Moduls, später Arbeitsblätter) als Jobs in der Datenbank:
// - höchstens ein aktiver Job je Art und Ziel (Unique-Index); weitere Anfragen hängen sich an,
// - ein Runner im Prozess arbeitet höchstens MAX_RUNNING Jobs gleichzeitig ab,
// - Heartbeat während der Arbeit; nach einem Neustart laufen liegengebliebene Jobs weiter
//   (der Handler überspringt, was schon fertig gespeichert ist),
// - JobPause: später weitermachen (Ratenlimit, Tagesbudget), sonst failed mit Fehlercode.

/** @typedef {import('node:sqlite').DatabaseSync} DatabaseSync */

const MAX_RUNNING = 2;
const TICK_MS = 1_000;
/** Ohne Heartbeat so lange gilt ein laufender Job als liegengeblieben (Absturz, Neustart) */
export const STALE_AFTER_MS = 2 * 60_000;
/** Heartbeat eines laufenden Jobs, auch während ein langer KI-Aufruf läuft */
const HEARTBEAT_MS = 30_000;

/**
 * @typedef {object} Job
 * @property {number} id
 * @property {'generate' | 'sheet'} kind
 * @property {string} targetKey z. B. «mv:123:2» oder «sheet:<id>»
 * @property {'queued' | 'running' | 'done' | 'failed'} status
 * @property {string | null} step
 * @property {number} done
 * @property {number} total
 * @property {string | null} error
 * @property {number} attempts
 * @property {string | null} nextAttemptAt
 * @property {string | null} requestedBy
 * @property {string} createdAt
 * @property {string} updatedAt
 */

/** Später weitermachen statt scheitern */
export class JobPause extends Error {
  /**
   * @param {string} reason z. B. «rate_limited», «budget»
   * @param {Date} retryAt
   * @param {{ countsAsAttempt?: boolean }} [options] false: kein Fehlversuch (Budget, Quote, Neustart)
   */
  constructor(reason, retryAt, { countsAsAttempt = true } = {}) {
    super(reason);
    this.reason = reason;
    this.retryAt = retryAt;
    this.countsAsAttempt = countsAsAttempt;
  }
}

/** Endgültig gescheitert, mit einem Code für die Oberfläche */
export class JobFailure extends Error {
  /** @param {string} code */
  constructor(code) {
    super(code);
    this.code = code;
  }
}

/**
 * @param {Record<string, any>} row
 * @returns {Job}
 */
const toJob = (row) => ({
  id: Number(row.id),
  kind: row.kind,
  targetKey: String(row.target_key),
  status: row.status,
  step: row.step ?? null,
  done: Number(row.done),
  total: Number(row.total),
  error: row.error ?? null,
  attempts: Number(row.attempts),
  nextAttemptAt: row.next_attempt_at ?? null,
  requestedBy: row.requested_by ?? null,
  createdAt: String(row.created_at),
  updatedAt: String(row.updated_at),
});

/**
 * Neuester Job einer Art und eines Ziels (aktiv oder abgeschlossen), oder null.
 * @param {DatabaseSync} db
 * @param {Job['kind']} kind
 * @param {string} targetKey
 * @returns {Job | null}
 */
export function latestJob(db, kind, targetKey) {
  const row = db.prepare('SELECT * FROM job WHERE kind = ? AND target_key = ? ORDER BY id DESC LIMIT 1').get(kind, targetKey);
  return row ? toJob(row) : null;
}

/**
 * Stellt einen Job ein. Läuft schon einer für dasselbe Ziel, kommt dieser zurück (created false).
 * @param {DatabaseSync} db
 * @param {{ kind: Job['kind'], targetKey: string, total?: number, requestedBy?: string | null, now?: Date }} job
 * @returns {{ job: Job, created: boolean }}
 */
export function enqueueJob(db, { kind, targetKey, total = 0, requestedBy = null, now = new Date() }) {
  const stamp = now.toISOString();
  const { changes } = db.prepare(`
    INSERT INTO job (kind, target_key, status, done, total, attempts, requested_by, created_at, updated_at)
    VALUES (?, ?, 'queued', 0, ?, 0, ?, ?, ?)
    ON CONFLICT (kind, target_key) WHERE status IN ('queued', 'running') DO NOTHING
  `).run(kind, targetKey, total, requestedBy, stamp, stamp);
  const row = db.prepare(`
    SELECT * FROM job WHERE kind = ? AND target_key = ? AND status IN ('queued', 'running') ORDER BY id DESC LIMIT 1
  `).get(kind, targetKey);
  return { job: toJob(/** @type {Record<string, any>} */ (row)), created: Number(changes) > 0 };
}

/**
 * @typedef {object} JobContext
 * @property {(progress: { done?: number, total?: number, step?: string | null }) => void} progress
 *   Fortschritt speichern (zählt auch als Heartbeat)
 * @property {() => void} resetAttempts ein Teil ist gelungen: Fehlversuche zählen neu
 * @property {() => boolean} shouldStop der Server fährt herunter: zwischen zwei Teilen aufhören
 * @property {() => Date} now
 */

/**
 * @typedef {(job: Job, context: JobContext) => Promise<void>} JobHandler
 */

/**
 * Runner im Prozess.
 * @param {object} options
 * @param {DatabaseSync} options.db
 * @param {Partial<Record<Job['kind'], JobHandler>>} options.handlers
 * @param {() => Date} [options.now]
 * @param {(error: unknown, job: Job) => void} [options.onError] unerwartete Fehler (Log)
 */
export function createJobRunner({ db, handlers, now = () => new Date(), onError = () => {} }) {
  /** @type {Map<number, Promise<void>>} */
  const running = new Map();
  /** @type {ReturnType<typeof setInterval> | null} */
  let timer = null;
  let stopped = false;

  /** @param {number} id @param {Record<string, unknown>} fields */
  const update = (id, fields) => {
    const assignments = [...Object.keys(fields).map((name) => `${name} = ?`), 'updated_at = ?', 'heartbeat_at = ?'];
    db.prepare(`UPDATE job SET ${assignments.join(', ')} WHERE id = ?`)
      .run(.../** @type {any[]} */ (Object.values(fields)), now().toISOString(), now().toISOString(), id);
  };

  /**
   * Liegengebliebene Jobs wieder einreihen: beim Start alle «laufenden» (in diesem Prozess läuft
   * noch keiner), danach solche ohne Heartbeat seit STALE_AFTER_MS, ausser sie laufen hier.
   * @param {{ all?: boolean }} [options]
   */
  const recover = ({ all = false } = {}) => {
    const staleBefore = all ? '9999' : new Date(now().getTime() - STALE_AFTER_MS).toISOString();
    db.prepare(`
      UPDATE job SET status = 'queued', updated_at = ?
      WHERE status = 'running' AND (heartbeat_at IS NULL OR heartbeat_at < ?)
        AND id NOT IN (SELECT value FROM json_each(?))
    `).run(now().toISOString(), staleBefore, JSON.stringify([...running.keys()]));
  };

  /** @param {Job} job */
  const run = async (job) => {
    const handler = handlers[job.kind];
    let attempts = job.attempts;
    const heartbeat = setInterval(() => update(job.id, {}), HEARTBEAT_MS);
    heartbeat.unref();
    try {
      if (!handler) throw new JobFailure('no_handler');
      await handler(job, {
        progress: ({ done, total, step }) => {
          /** @type {Record<string, unknown>} */
          const fields = {};
          if (done !== undefined) fields.done = done;
          if (total !== undefined) fields.total = total;
          if (step !== undefined) fields.step = step;
          update(job.id, fields);
        },
        resetAttempts: () => {
          attempts = 0;
          job.attempts = 0;
          update(job.id, { attempts: 0 });
        },
        shouldStop: () => stopped,
        now,
      });
      update(job.id, { status: 'done', error: null, next_attempt_at: null });
    } catch (error) {
      if (error instanceof JobPause) {
        update(job.id, {
          status: 'queued', error: error.reason, next_attempt_at: error.retryAt.toISOString(),
          attempts: error.countsAsAttempt ? attempts + 1 : attempts,
        });
      } else if (error instanceof JobFailure) {
        update(job.id, { status: 'failed', error: error.code, next_attempt_at: null });
      } else {
        onError(error, job);
        update(job.id, { status: 'failed', error: 'internal', next_attempt_at: null });
      }
    } finally {
      clearInterval(heartbeat);
    }
  };

  /** Startet, was fällig ist (höchstens MAX_RUNNING gleichzeitig) */
  const tick = () => {
    if (stopped) return;
    recover();
    const free = MAX_RUNNING - running.size;
    if (free <= 0) return;
    const stamp = now().toISOString();
    const due = db.prepare(`
      SELECT * FROM job WHERE status = 'queued' AND (next_attempt_at IS NULL OR next_attempt_at <= ?)
      ORDER BY id LIMIT ?
    `).all(stamp, free + running.size).map(toJob).filter((job) => !running.has(job.id)).slice(0, free);
    for (const job of due) {
      update(job.id, { status: 'running' });
      const promise = run({ ...job, status: 'running' }).finally(() => {
        running.delete(job.id);
        // Gleich weiter, statt auf den nächsten Takt zu warten
        queueMicrotask(tick);
      });
      running.set(job.id, promise);
    }
  };

  return {
    start() {
      recover({ all: true });
      timer = setInterval(tick, TICK_MS);
      timer.unref();
      tick();
    },
    /** Neuer Job eingestellt: nicht auf den Takt warten */
    kick() {
      queueMicrotask(tick);
    },
    /** Für Tests: arbeitet alles Fällige ab, bis nichts mehr läuft */
    async drain() {
      tick();
      while (running.size > 0) {
        await Promise.all([...running.values()]);
        tick();
      }
    },
    recover,
    async stop() {
      stopped = true;
      if (timer) clearInterval(timer);
      await Promise.allSettled([...running.values()]);
    },
  };
}
