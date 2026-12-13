// Adressprüfung für die Anmeldung mit Passwort (shared/email.js): jede Domain, nur ASCII-Form.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { checkEmail, passwordProblem } from '../shared/email.js';

test('checkEmail: gültige Adressen jeder Domain, getrimmt und klein geschrieben', () => {
  assert.deepEqual(checkEmail('  Max.Muster@STU.GBCHUR.CH '), { ok: true, email: 'max.muster@stu.gbchur.ch' });
  for (const email of ['lea@gmail.com', 'a_b-c+tag@mail.example.ch', 'x1@sub.domain.co.uk']) assert.equal(checkEmail(email).ok, true, email);
});

test('checkEmail: leer und ungültige Formen', () => {
  assert.deepEqual(checkEmail('   '), { ok: false, problem: 'empty' });
  for (const email of ['max', 'max@', '@gmail.com', 'max@gmail', 'max..m@gmail.com', '.max@gmail.com', 'max.@gmail.com', 'a@b@gmail.com',
    'mäx@gmail.com', 'max@gmäil.com', 'max @gmail.com', 'max@-gmail.com', 'max@gmail.c0m', 'max@gmail..com', `${'a'.repeat(65)}@gmail.com`,
    'max​@gmail.com', 'max@gmail.com\u0000']) {
    assert.deepEqual(checkEmail(email), { ok: false, problem: 'format' }, JSON.stringify(email));
  }
});

test('passwordProblem: 8 bis 128 Zeichen', () => {
  assert.match(String(passwordProblem('1234567')), /at least 8/);
  assert.equal(passwordProblem('12345678'), null);
  assert.equal(passwordProblem('x'.repeat(128)), null);
  assert.match(String(passwordProblem('x'.repeat(129))), /at most 128/);
});
