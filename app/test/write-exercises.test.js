// Befehl tools/write-exercises.js als eigener Prozess auf einer Temp-Datenbank: ohne Freigabe
// bricht er ab und stellt nichts ein; mit Freigabe stellt er Jobs ohne Person ein (nur Pilot-
// Module, nur importierte) und zeigt beim zweiten Aufruf den Stand. Er ruft die KI nie selbst auf.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { migrate, openDatabase } from '../server/db.js';
import { MIGRATIONS } from '../server/migrations.js';
import { saveModule } from '../server/modules/store.js';
import { MODULE_901 } from './fixtures/module-901.js';
import { runTool } from './helpers/run-tool.js';

const scratch = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'studymate-write-exercises-'));
after(() => fs.rmSync(scratch, { recursive: true, force: true }));

/** Temp-Datenbank mit 901 und 902 (importiert) und ein Katalog mit 901–903 (903 nicht im Pilot) */
function prepare(/** @type {string} */ name) {
  const dbFile = path.join(scratch, `${name}.db`);
  const db = openDatabase(dbFile);
  db.exec('CREATE TABLE "user" (id TEXT PRIMARY KEY)');
  migrate(db, MIGRATIONS);
  saveModule(db, MODULE_901, { sourceFile: 'module-901.js', sourceSha256: 'test' });
  saveModule(db, { ...MODULE_901, number: '902' }, { sourceFile: 'module-902.js', sourceSha256: 'test' });
  db.close();
  const catalogFile = path.join(scratch, `${name}-katalog.json`);
  fs.writeFileSync(catalogFile, JSON.stringify({
    modules: [
      { number: '901', version: 2, title: 'Testmodul', pilot: true },
      { number: '902', version: 2, title: 'Testmodul 2', pilot: true },
      { number: '903', version: 1, title: 'Nicht im Pilot', pilot: false },
      { number: '904', version: 1, title: 'Nicht importiert', pilot: true },
    ],
  }));
  const jobs = () => {
    const check = openDatabase(dbFile);
    const rows = check.prepare("SELECT target_key, status, requested_by FROM job WHERE kind = 'generate' ORDER BY id").all()
      .map((row) => [row.target_key, row.status, row.requested_by]);
    check.close();
    return rows;
  };
  return { env: { STUDYMATE_DB: dbFile, STUDYMATE_CATALOG: catalogFile }, jobs };
}

test('Ohne Key oder ohne Zustimmung: Abbruch mit Grund, kein Job', async () => {
  const { env, jobs } = prepare('ohne');
  const noKey = await runTool('write-exercises.js', [], { ...env, STUDYMATE_MBK_AI_CONSENT: 'yes' });
  assert.equal(noKey.code, 1);
  assert.match(noKey.stderr, /STUDYMATE_AI_MODULE_EXERCISES ist nicht «1»/);
  assert.match(noKey.stderr, /kein ANTHROPIC_API_KEY/);
  const noConsent = await runTool('write-exercises.js', [], { ...env, ANTHROPIC_API_KEY: 'sk-test-nie-benutzt' });
  assert.equal(noConsent.code, 1);
  assert.match(noConsent.stderr, /STUDYMATE_MBK_AI_CONSENT ist nicht «yes»/);
  assert.deepEqual(jobs(), []);
});

test('Mit Freigabe: Jobs ohne Person für importierte Pilot-Module, zweiter Aufruf zeigt den Stand', async () => {
  const { env, jobs } = prepare('mit');
  const ready = { ...env, ANTHROPIC_API_KEY: 'sk-test-nie-benutzt', STUDYMATE_MBK_AI_CONSENT: 'yes', STUDYMATE_AI_MODULE_EXERCISES: '1' };
  const first = await runTool('write-exercises.js', [], ready);
  assert.equal(first.code, 0, first.stderr);
  assert.match(first.stdout, /^\+ M901: eingestellt, 0\/3 Handlungsziele, 0 Fragen$/m);
  assert.match(first.stdout, /^\+ M902: eingestellt/m);
  assert.match(first.stdout, /M904: Modulbeschreibung fehlt/);
  assert.doesNotMatch(first.stdout, /M903/);
  assert.match(first.stdout, /3 Module: 0 fertig, 2 neu eingestellt, 0 Fragen bisher\. Tagesbudget 5 USD\./);
  assert.deepEqual(jobs(), [['mv:901:2', 'queued', null], ['mv:902:2', 'queued', null]]);

  const second = await runTool('write-exercises.js', ['M901'], ready);
  assert.equal(second.code, 0, second.stderr);
  assert.match(second.stdout, /^ {2}M901: eingestellt/m);
  assert.match(second.stdout, /1 Module: 0 fertig, 0 neu eingestellt/);
  assert.equal(jobs().length, 2);
});

test('Unbekannte oder nicht unterrichtete Nummer: Abbruch ohne Job', async () => {
  const { env, jobs } = prepare('falsch');
  const result = await runTool('write-exercises.js', ['903', '999'],
    { ...env, ANTHROPIC_API_KEY: 'sk-test-nie-benutzt', STUDYMATE_MBK_AI_CONSENT: 'yes' });
  assert.equal(result.code, 2);
  assert.match(result.stderr, /Nicht im Pilot-Katalog: M903, M999/);
  assert.deepEqual(jobs(), []);
});
