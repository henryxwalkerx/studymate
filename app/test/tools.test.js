import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { REAL_DATA_DIR, REAL_DATA_FILE, assertOutsideRealData } from '../tools/lernfluss-paths.js';
import { NET_SET_ID, OSI_SET_ID, makeLernflussTestData } from '../tools/lernfluss-testdata.js';

test('assertOutsideRealData lehnt den Ordner der echten Daten ab', () => {
  assert.throws(() => assertOutsideRealData(REAL_DATA_FILE), /Abbruch/);
  assert.throws(() => assertOutsideRealData(path.join(REAL_DATA_DIR, 'kopie.json')), /Abbruch/);
  assert.throws(() => assertOutsideRealData(path.join(REAL_DATA_DIR, 'unter', '..', 'sets.json')), /Abbruch/);
});

test('assertOutsideRealData erlaubt Temp-Dateien und ähnliche Namen', () => {
  assert.doesNotThrow(() => assertOutsideRealData(path.join(os.tmpdir(), 'lernfluss-check', 'sets.json')));
  assert.doesNotThrow(() => assertOutsideRealData(`${REAL_DATA_DIR}-kopie/sets.json`));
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
