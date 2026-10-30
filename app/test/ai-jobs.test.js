// Jobs in der Datenbank (server/ai/jobs.js): ein aktiver Job je Art und Ziel, Pause mit späterem
// Versuch, endgültiges Scheitern mit Code, unerwartete Fehler, Neustart (liegengebliebene Jobs)
// und höchstens zwei gleichzeitig laufende Jobs. Eigene Handler, keine KI.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { migrate, openDatabase } from '../server/db.js';
import { JobFailure, JobPause, STALE_AFTER_MS, createJobRunner, enqueueJob, latestJob } from '../server/ai/jobs.js';
import { MIGRATIONS } from '../server/migrations.js';
import { deferred, until } from './helpers/ai-fakes.js';

function newDb() {
  const db = openDatabase(':memory:');
  db.exec('CREATE TABLE "user" (id TEXT PRIMARY KEY)');
  migrate(db, MIGRATIONS);
  db.exec(`INSERT INTO "user" (id) VALUES ('person-a'), ('person-b')`);
  return db;
}

/** Uhr, die der Test vorstellt */
function clock(start = '2026-10-30T10:00:00.000Z') {
  let time = new Date(start).getTime();
  return {
    now: () => new Date(time),
    advance: (/** @type {number} */ ms) => {
      time += ms;
    },
  };
}

/** @param {import('node:sqlite').DatabaseSync} db @param {number} id */
const row = (db, id) => /** @type {Record<string, any>} */ (db.prepare('SELECT * FROM job WHERE id = ?').get(id));

test('enqueueJob: ein aktiver Job je Art und Ziel; der zweite Aufruf bekommt denselben (created false)', () => {
  const db = newDb();
  const first = enqueueJob(db, { kind: 'generate', targetKey: 'mv:901:2', total: 3, requestedBy: 'person-a' });
  const second = enqueueJob(db, { kind: 'generate', targetKey: 'mv:901:2', total: 9, requestedBy: 'person-b' });
  assert.equal(first.created, true);
  assert.equal(second.created, false);
  assert.equal(second.job.id, first.job.id);
  assert.deepEqual([second.job.total, second.job.requestedBy, second.job.status], [3, 'person-a', 'queued'], 'der erste bleibt, wie er ist');
  // Anderes Ziel oder andere Art: eigener Job
  assert.equal(enqueueJob(db, { kind: 'generate', targetKey: 'mv:901:3' }).created, true);
  assert.equal(enqueueJob(db, { kind: 'sheet', targetKey: 'mv:901:2' }).created, true);
  assert.equal(Number(db.prepare('SELECT count(*) AS n FROM job').get()?.n), 3);
  // Auch «running» zählt als aktiv
  db.prepare("UPDATE job SET status = 'running' WHERE id = ?").run(first.job.id);
  assert.equal(enqueueJob(db, { kind: 'generate', targetKey: 'mv:901:2' }).job.id, first.job.id);
  // Abgeschlossen oder gescheitert: ein neuer Job ist möglich; latestJob nennt den neuesten
  db.prepare("UPDATE job SET status = 'failed', error = 'refusal' WHERE id = ?").run(first.job.id);
  const again = enqueueJob(db, { kind: 'generate', targetKey: 'mv:901:2', total: 3 });
  assert.equal(again.created, true);
  assert.notEqual(again.job.id, first.job.id);
  assert.equal(latestJob(db, 'generate', 'mv:901:2')?.id, again.job.id);
  assert.equal(latestJob(db, 'generate', 'mv:999:1'), null);
  // Die Datenbank selbst verhindert zwei aktive Jobs
  assert.throws(() => db.prepare(`INSERT INTO job (kind, target_key, status, created_at, updated_at)
    VALUES ('generate', 'mv:901:2', 'queued', 'x', 'x')`).run(), /UNIQUE/);
});

test('Runner: Erfolg → done mit Fortschritt; JobFailure → failed mit Code; unerwarteter Fehler → failed «internal»', async () => {
  const db = newDb();
  const time = clock();
  /** @type {unknown[]} */
  const logged = [];
  const runner = createJobRunner({
    db,
    now: time.now,
    onError: (error) => logged.push(error),
    handlers: {
      generate: async (job, { progress }) => {
        if (job.targetKey === 'ok') {
          progress({ done: 1, total: 2, step: 'writing' });
          progress({ done: 2 });
        } else if (job.targetKey === 'fail') {
          throw new JobFailure('refusal');
        } else {
          throw new TypeError('kaputt');
        }
      },
    },
  });
  const ok = enqueueJob(db, { kind: 'generate', targetKey: 'ok' }).job;
  const fail = enqueueJob(db, { kind: 'generate', targetKey: 'fail' }).job;
  const boom = enqueueJob(db, { kind: 'generate', targetKey: 'boom' }).job;
  const orphan = enqueueJob(db, { kind: 'sheet', targetKey: 'sheet:x' }).job;
  await runner.drain();
  assert.deepEqual(['status', 'done', 'total', 'step', 'error'].map((key) => row(db, ok.id)[key]), ['done', 2, 2, 'writing', null]);
  assert.equal(row(db, ok.id).heartbeat_at, time.now().toISOString());
  assert.deepEqual([row(db, fail.id).status, row(db, fail.id).error], ['failed', 'refusal']);
  assert.deepEqual([row(db, boom.id).status, row(db, boom.id).error], ['failed', 'internal']);
  assert.equal(logged.length, 1);
  assert.ok(logged[0] instanceof TypeError);
  assert.deepEqual([row(db, orphan.id).status, row(db, orphan.id).error], ['failed', 'no_handler']);
});

test('JobPause: zurück in die Warteschlange mit next_attempt_at; erst danach ein neuer Versuch, attempts zählt', async () => {
  const db = newDb();
  const time = clock();
  /** @type {number[]} */
  const attemptsSeen = [];
  const runner = createJobRunner({
    db,
    now: time.now,
    handlers: {
      generate: async (job, { now }) => {
        attemptsSeen.push(job.attempts);
        if (job.attempts < 2) throw new JobPause('rate_limited', new Date(now().getTime() + 60_000));
      },
    },
  });
  const { job } = enqueueJob(db, { kind: 'generate', targetKey: 'mv:901:2' });
  await runner.drain();
  const paused = row(db, job.id);
  assert.deepEqual([paused.status, paused.error, paused.attempts, paused.next_attempt_at],
    ['queued', 'rate_limited', 1, '2026-10-30T10:01:00.000Z']);
  assert.equal(latestJob(db, 'generate', 'mv:901:2')?.nextAttemptAt, '2026-10-30T10:01:00.000Z');
  // Noch nicht fällig: nichts passiert
  time.advance(59_999);
  await runner.drain();
  assert.deepEqual(attemptsSeen, [0]);
  // Auch ein zweiter Job für dasselbe Ziel entsteht in der Pause nicht
  assert.equal(enqueueJob(db, { kind: 'generate', targetKey: 'mv:901:2' }).created, false);
  time.advance(1);
  await runner.drain();
  assert.deepEqual(attemptsSeen, [0, 1]);
  assert.equal(row(db, job.id).attempts, 2);
  time.advance(60_000);
  await runner.drain();
  assert.deepEqual(attemptsSeen, [0, 1, 2]);
  assert.deepEqual([row(db, job.id).status, row(db, job.id).error, row(db, job.id).next_attempt_at], ['done', null, null]);
});

test('Höchstens zwei Jobs laufen gleichzeitig; der dritte startet, sobald einer fertig ist', async () => {
  const db = newDb();
  const gates = new Map([['a', deferred()], ['b', deferred()], ['c', deferred()]]);
  /** @type {string[]} */
  const started = [];
  const runner = createJobRunner({
    db,
    handlers: {
      generate: async (job) => {
        started.push(job.targetKey);
        await gates.get(job.targetKey)?.promise;
      },
    },
  });
  for (const key of gates.keys()) enqueueJob(db, { kind: 'generate', targetKey: key });
  const drained = runner.drain();
  await until(() => started.length === 2);
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.deepEqual(started, ['a', 'b']);
  assert.equal(Number(db.prepare("SELECT count(*) AS n FROM job WHERE status = 'running'").get()?.n), 2);
  gates.get('a')?.resolve();
  await until(() => started.length === 3);
  gates.get('b')?.resolve();
  gates.get('c')?.resolve();
  await drained;
  assert.equal(Number(db.prepare("SELECT count(*) AS n FROM job WHERE status = 'done'").get()?.n), 3);
});

test('Neustart: start() reiht alle «laufenden» Jobs wieder ein, auch mit frischem Heartbeat', async () => {
  const db = newDb();
  const time = clock();
  const { job } = enqueueJob(db, { kind: 'generate', targetKey: 'mv:901:2' });
  db.prepare("UPDATE job SET status = 'running', heartbeat_at = ? WHERE id = ?").run(time.now().toISOString(), job.id);
  /** @type {number[]} */
  const ran = [];
  const runner = createJobRunner({ db, now: time.now, handlers: { generate: async (j) => void ran.push(j.id) } });
  runner.start();
  try {
    await runner.drain();
    assert.deepEqual(ran, [job.id]);
    assert.equal(row(db, job.id).status, 'done');
  } finally {
    await runner.stop();
  }
});

test('recover(): nur liegengebliebene Jobs (ohne Heartbeat seit 2 Minuten), nie einen, der hier läuft', async () => {
  const db = newDb();
  const time = clock();
  const gate = deferred();
  const runner = createJobRunner({ db, now: time.now, handlers: { generate: async () => gate.promise } });
  const stale = enqueueJob(db, { kind: 'generate', targetKey: 'stale' }).job;
  const fresh = enqueueJob(db, { kind: 'generate', targetKey: 'fresh' }).job;
  const never = enqueueJob(db, { kind: 'generate', targetKey: 'never' }).job;
  const old = new Date(time.now().getTime() - STALE_AFTER_MS - 1).toISOString();
  const recent = new Date(time.now().getTime() - STALE_AFTER_MS + 1000).toISOString();
  db.prepare("UPDATE job SET status = 'running', heartbeat_at = ? WHERE id = ?").run(old, stale.id);
  db.prepare("UPDATE job SET status = 'running', heartbeat_at = ? WHERE id = ?").run(recent, fresh.id);
  db.prepare("UPDATE job SET status = 'running', heartbeat_at = NULL WHERE id = ?").run(never.id);
  runner.recover();
  assert.equal(row(db, stale.id).status, 'queued');
  assert.equal(row(db, fresh.id).status, 'running', 'Heartbeat vor weniger als 2 Minuten: läuft anderswo noch');
  assert.equal(row(db, never.id).status, 'queued');

  // Ein Job, der in diesem Prozess läuft, bleibt, auch wenn sein Heartbeat alt ist
  db.prepare("UPDATE job SET status = 'done' WHERE id IN (?, ?)").run(never.id, fresh.id);
  runner.kick();
  await until(() => row(db, stale.id).status === 'running');
  time.advance(STALE_AFTER_MS + 60_000);
  runner.recover();
  assert.equal(row(db, stale.id).status, 'running');
  gate.resolve();
  await runner.drain();
  assert.equal(row(db, stale.id).status, 'done');
});

test('stop(): wartet auf laufende Jobs; danach startet kick() nichts mehr', async () => {
  const db = newDb();
  const gate = deferred();
  /** @type {string[]} */
  const started = [];
  const runner = createJobRunner({ db, handlers: { generate: async (job) => { started.push(job.targetKey); await gate.promise; } } });
  enqueueJob(db, { kind: 'generate', targetKey: 'eins' });
  runner.kick();
  await until(() => started.length === 1);
  const stopped = runner.stop();
  gate.resolve();
  await stopped;
  enqueueJob(db, { kind: 'generate', targetKey: 'zwei' });
  runner.kick();
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.deepEqual(started, ['eins']);
  assert.equal(latestJob(db, 'generate', 'zwei')?.status, 'queued');
});

test('JobPause ohne Fehlversuch (countsAsAttempt false) lässt attempts stehen; resetAttempts setzt auf 0', async () => {
  const db = newDb();
  const time = clock();
  /** @type {Array<[string, number]>} */
  const seen = [];
  let run = 0;
  const runner = createJobRunner({
    db,
    now: time.now,
    handlers: {
      generate: async (job, { now, resetAttempts }) => {
        run++;
        seen.push([`Lauf ${run}`, job.attempts]);
        if (run === 1) throw new JobPause('rate_limited', now());
        if (run === 2) throw new JobPause('budget', now(), { countsAsAttempt: false });
        if (run === 3) throw new JobPause('shutdown', now(), { countsAsAttempt: false });
        if (run === 4) {
          resetAttempts();
          assert.equal(job.attempts, 0, 'auch im Job-Objekt');
          assert.equal(row(db, job.id).attempts, 0, 'sofort in der Datenbank');
          throw new JobPause('rate_limited', now());
        }
      },
    },
  });
  const { job } = enqueueJob(db, { kind: 'generate', targetKey: 'mv:901:2' });
  for (let i = 0; i < 5; i++) await runner.drain();
  assert.deepEqual(seen, [['Lauf 1', 0], ['Lauf 2', 1], ['Lauf 3', 1], ['Lauf 4', 1], ['Lauf 5', 1]]);
  assert.equal(row(db, job.id).status, 'done');
  // Lauf 4: zurückgesetzt, dann ein neuer Fehlversuch → 1
  assert.equal(row(db, job.id).attempts, 1);
});

test('shouldStop(): false während des Betriebs, true nach stop()', async () => {
  const db = newDb();
  const gate = deferred();
  /** @type {boolean[]} */
  const answers = [];
  const runner = createJobRunner({
    db,
    handlers: {
      generate: async (_job, { shouldStop }) => {
        answers.push(shouldStop());
        await gate.promise;
        answers.push(shouldStop());
      },
    },
  });
  enqueueJob(db, { kind: 'generate', targetKey: 'mv:901:2' });
  runner.kick();
  await until(() => answers.length === 1);
  const stopped = runner.stop();
  gate.resolve();
  await stopped;
  assert.deepEqual(answers, [false, true]);
});

test('Heartbeat alle 30 Sekunden während ein Job läuft (auch ohne Fortschritt); danach keiner mehr', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const db = newDb();
  const time = clock();
  const gate = deferred();
  let started = false;
  const runner = createJobRunner({
    db,
    now: time.now,
    handlers: {
      generate: async () => {
        started = true;
        await gate.promise;
      },
    },
  });
  const { job } = enqueueJob(db, { kind: 'generate', targetKey: 'mv:901:2' });
  runner.kick();
  await new Promise((resolve) => setImmediate(resolve));
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(started, true);
  const first = row(db, job.id).heartbeat_at;
  assert.equal(first, '2026-10-30T10:00:00.000Z');
  time.advance(29_000);
  t.mock.timers.tick(29_000);
  assert.equal(row(db, job.id).heartbeat_at, first, 'vor 30 s kein Heartbeat');
  time.advance(1_000);
  t.mock.timers.tick(1_000);
  assert.equal(row(db, job.id).heartbeat_at, '2026-10-30T10:00:30.000Z');
  assert.equal(row(db, job.id).updated_at, '2026-10-30T10:00:30.000Z');
  assert.equal(row(db, job.id).status, 'running', 'der Heartbeat ändert sonst nichts');
  // Drei Minuten mit Heartbeat: gilt nicht als liegengeblieben
  for (let i = 0; i < 6; i++) {
    time.advance(30_000);
    t.mock.timers.tick(30_000);
  }
  runner.recover();
  assert.equal(row(db, job.id).status, 'running');
  assert.equal(row(db, job.id).heartbeat_at, '2026-10-30T10:03:30.000Z');
  gate.resolve();
  await runner.drain();
  const finished = row(db, job.id).heartbeat_at;
  time.advance(60_000);
  t.mock.timers.tick(60_000);
  assert.equal(row(db, job.id).heartbeat_at, finished, 'nach dem Ende kein Heartbeat mehr');
});
