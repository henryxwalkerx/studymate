import assert from 'node:assert/strict';
import { test } from 'node:test';
import { moduleLabel, modulePath, parseModuleInput } from '../shared/modules.js';
import { matchRoute } from '../shared/routes.js';

test('parseModuleInput erkennt die erlaubten Schreibweisen', () => {
  for (const input of ['M123', 'm123', 'm 123', 'M 123', '123', ' 123 ', ' 0123 ', 'M0123']) {
    assert.equal(parseModuleInput(input), '123', input);
  }
  assert.equal(parseModuleInput('M999'), '999');
  assert.equal(parseModuleInput('m 100'), '100');
});

test('parseModuleInput lehnt alles ab, was keine dreistellige Modulnummer ist', () => {
  for (const input of ['', '   ', 'M', 'abc', '12', 'M12', '1234', 'M 1234', '0', 'M0', '000', '099', 'M-123', 'M123a', '12 3', 'MM123', '١٢٣']) {
    assert.equal(parseModuleInput(input), null, JSON.stringify(input));
  }
});

test('moduleLabel und modulePath', () => {
  assert.equal(moduleLabel('123'), 'M123');
  assert.equal(modulePath('123'), '/module/123');
  assert.equal(modulePath('123', 'practice'), '/module/123/practice');
});

test('matchRoute kennt Startseite und Anmeldung, sonst nichts', () => {
  assert.deepEqual(matchRoute('/'), { name: 'home', params: {} });
  assert.deepEqual(matchRoute('/login'), { name: 'login', params: {} });
  assert.equal(matchRoute('/login/'), null);
  assert.equal(matchRoute('/module/123'), null);
  assert.equal(matchRoute(''), null);
});
