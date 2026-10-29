import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { REAL_DATA_DIR, REAL_DATA_FILE, assertOutsideRealData, isInRealData } from '../tools/lernfluss-paths.js';
import { NET_SET_ID, OSI_SET_ID, makeLernflussTestData } from '../tools/lernfluss-testdata.js';
import { validateTestPort } from '../tools/lernfluss-test-server.js';
import { compareWithManifest } from '../tools/lernfluss-manifest.js';

const scratch = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'studymate-tools-test-'));
after(() => fs.rmSync(scratch, { recursive: true, force: true }));

test('Schutz: Pfade im Datenordner werden erkannt, auch in anderer Schreibweise', () => {
  const variants = [
    REAL_DATA_FILE,
    path.join(REAL_DATA_DIR, 'kopie.json'),
    path.join(REAL_DATA_DIR, 'unter', '..', 'sets.json'),
    `${REAL_DATA_DIR}${path.sep}..x.json`,
    REAL_DATA_DIR.replace(/data$/, 'DATA'),
    path.join(REAL_DATA_DIR.replace(/data$/, 'Data'), 'SETS.JSON'),
    path.join(REAL_DATA_DIR.replace(/data$/, 'DATA'), 'neu', 'sets.json'),
  ];
  for (const file of variants) {
    assert.equal(isInRealData(file), true, file);
    assert.throws(() => assertOutsideRealData(file), /Abbruch/, file);
  }
});

test('Schutz: Symlinks auf den Datenordner und auf die Lerndatei werden erkannt (nur angelegt, nie gelesen)', () => {
  if (!fs.existsSync(REAL_DATA_DIR)) return;
  const dirLink = path.join(scratch, 'link-auf-data');
  fs.symlinkSync(REAL_DATA_DIR, dirLink);
  assert.equal(isInRealData(path.join(dirLink, 'neu.json')), true);
  if (fs.existsSync(REAL_DATA_FILE)) {
    const fileLink = path.join(scratch, 'link-auf-sets.json');
    fs.symlinkSync(REAL_DATA_FILE, fileLink);
    assert.equal(isInRealData(fileLink), true);
  }
});

test('Schutz: Temp-Dateien und ähnliche Namen sind erlaubt', () => {
  assert.equal(isInRealData(path.join(scratch, 'sets.json')), false);
  assert.equal(isInRealData(`${REAL_DATA_DIR}-kopie/sets.json`), false);
  assert.equal(isInRealData(path.join(REAL_DATA_DIR, '..', 'datax', 'sets.json')), false);
  assert.doesNotThrow(() => assertOutsideRealData(path.join(os.tmpdir(), 'lernfluss-check', 'sets.json')));
});

test('Testport: nur 1024–65535 und nie 2990–3010', () => {
  assert.equal(validateTestPort('4790'), 4790);
  assert.equal(validateTestPort(3011), 3011);
  for (const bad of [undefined, '', 'abc', '0', '80', '2990', '3000', '3005', '3010', '70000', '4790.5']) {
    assert.throws(() => validateTestPort(bad), Error, String(bad));
  }
});

test('Lernfluss-Code entspricht dem Manifest (Tag lernfluss-1.0)', () => {
  assert.deepEqual(compareWithManifest(), []);
});

test('Testdaten: zwei Sets mit festen, eindeutigen IDs und gültigen Stufen', () => {
  const data = makeLernflussTestData();
  assert.equal(data.version, 1);
  assert.deepEqual(data.sets.map((set) => set.id), [NET_SET_ID, OSI_SET_ID]);
  const cardIds = data.sets.flatMap((set) => set.cards.map((card) => card.id));
  assert.equal(new Set(cardIds).size, cardIds.length);
  for (const set of data.sets) {
    assert.equal(set.cards.length, 6);
    for (const stage of Object.values(set.progress)) assert.ok([0, 1, 2].includes(stage));
  }
});

test('Manifest entspricht dem git-Tag lernfluss-1.0 (wenn git vorhanden ist)', (t) => {
  const git = process.env.STUDYMATE_GIT ?? '/Library/Developer/CommandLineTools/usr/bin/git';
  const lernflussDir = path.resolve(import.meta.dirname, '..', '..');
  if (!fs.existsSync(git) || !fs.existsSync(path.join(lernflussDir, '.git'))) return t.skip('kein git');
  const manifest = JSON.parse(fs.readFileSync(path.resolve(import.meta.dirname, '..', 'tools', 'lernfluss-manifest.json'), 'utf8'));
  for (const [rel, entry] of Object.entries(manifest.files)) {
    const content = execFileSync(git, ['-C', lernflussDir, 'show', `lernfluss-1.0:${rel}`]);
    assert.equal(createHash('sha256').update(content).digest('hex'), /** @type {{ sha256: string }} */ (entry).sha256, rel);
  }
});
