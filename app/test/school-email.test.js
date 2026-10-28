import assert from 'node:assert/strict';
import { test } from 'node:test';
import { SCHOOL_EMAIL_ERRORS, checkSchoolEmail } from '../shared/school-email.js';

test('gültige Schuladressen werden normalisiert', () => {
  assert.deepEqual(checkSchoolEmail('  Max.Muster@STU.GBCHUR.CH '), { ok: true, email: 'max.muster@stu.gbchur.ch' });
  assert.deepEqual(checkSchoolEmail('anna@stu.gbchur.ch'), { ok: true, email: 'anna@stu.gbchur.ch' });
  assert.deepEqual(checkSchoolEmail('a.b.c@stu.gbchur.ch'), { ok: true, email: 'a.b.c@stu.gbchur.ch' });
});

test('leere Eingabe', () => {
  assert.deepEqual(checkSchoolEmail(''), { ok: false, problem: 'empty' });
  assert.deepEqual(checkSchoolEmail('   '), { ok: false, problem: 'empty' });
});

test('fremde Domains und Tricks mit der Domain', () => {
  for (const input of ['max@gmail.com', 'max@evil.stu.gbchur.ch', 'max@stu.gbchur.ch.evil.com', 'max@gbchur.ch',
    'max@stu-gbchur.ch', 'max@stu.gbchur.chx', 'max@stu.gbchur.ch@evil.com', 'max']) {
    assert.deepEqual(checkSchoolEmail(input), { ok: false, problem: 'domain' }, input);
  }
});

test('ungültiger Teil vor dem @', () => {
  for (const input of ['max..muster@stu.gbchur.ch', 'a@b@stu.gbchur.ch', 'max muster@stu.gbchur.ch',
    '@stu.gbchur.ch', '.max@stu.gbchur.ch', 'max.@stu.gbchur.ch']) {
    assert.deepEqual(checkSchoolEmail(input), { ok: false, problem: 'format' }, input);
  }
});

test('jede Fehlermeldung nennt die erlaubte Domain', () => {
  for (const text of Object.values(SCHOOL_EMAIL_ERRORS)) assert.match(text, /@stu\.gbchur\.ch/);
});
