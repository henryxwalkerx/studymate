import assert from 'node:assert/strict';
import { test } from 'node:test';
import { SCHOOL_EMAIL_ERRORS, checkSchoolEmail } from '../shared/school-email.js';

test('gültige Schuladressen werden normalisiert', () => {
  assert.deepEqual(checkSchoolEmail('  Max.Muster@STU.GBCHUR.CH '), { ok: true, email: 'max.muster@stu.gbchur.ch' });
  assert.deepEqual(checkSchoolEmail('anna@stu.gbchur.ch'), { ok: true, email: 'anna@stu.gbchur.ch' });
  assert.deepEqual(checkSchoolEmail('a.b.c@stu.gbchur.ch'), { ok: true, email: 'a.b.c@stu.gbchur.ch' });
  assert.deepEqual(checkSchoolEmail('jean-luc.o_neil2@stu.gbchur.ch'), { ok: true, email: 'jean-luc.o_neil2@stu.gbchur.ch' });
});

test('leere Eingabe', () => {
  assert.deepEqual(checkSchoolEmail(''), { ok: false, problem: 'empty' });
  assert.deepEqual(checkSchoolEmail('   '), { ok: false, problem: 'empty' });
});

test('fremde Domains und Tricks mit der Domain', () => {
  for (const input of ['max@gmail.com', 'max@evil.stu.gbchur.ch', 'max@stu.gbchur.ch.evil.com', 'max@gbchur.ch',
    'max@stu-gbchur.ch', 'max@stu.gbchur.chx', 'max@stu.gbchur.ch@evil.com', 'max', 'max@stu.gbchur.ch\u200b',
    'max@stu.gbchur.ch.', 'max@xn--stu-gbchur-ch.example']) {
    assert.deepEqual(checkSchoolEmail(input), { ok: false, problem: 'domain' }, JSON.stringify(input));
  }
});

test('ungültiger Teil vor dem @: nur ASCII-Buchstaben, Ziffern, Punkt, Binde- und Unterstrich', () => {
  const invalid = [
    'max..muster@stu.gbchur.ch', 'a@b@stu.gbchur.ch', 'max muster@stu.gbchur.ch', '@stu.gbchur.ch',
    '.max@stu.gbchur.ch', 'max.@stu.gbchur.ch', 'max,muster@stu.gbchur.ch', 's.jäger@stu.gbchur.ch',
    '<img/src=x/onerror=alert(1)>@stu.gbchur.ch', 'max(comment)@stu.gbchur.ch', '"max"@stu.gbchur.ch',
    'max+alias@stu.gbchur.ch', 'max\u200b.muster@stu.gbchur.ch', 'max\u202e.muster@stu.gbchur.ch',
    'mаx@stu.gbchur.ch', // kyrillisches а
    'ｍａｘ@stu.gbchur.ch', // Vollbreite
    'max%40evil@stu.gbchur.ch', 'max\tmuster@stu.gbchur.ch', 'max\u0000@stu.gbchur.ch',
    `${'a'.repeat(65)}@stu.gbchur.ch`,
  ];
  for (const input of invalid) {
    assert.deepEqual(checkSchoolEmail(input), { ok: false, problem: 'format' }, JSON.stringify(input));
  }
  assert.equal(checkSchoolEmail(`${'a'.repeat(64)}@stu.gbchur.ch`).ok, true);
});

test('sehr lange Eingaben werden ohne Absturz abgelehnt', () => {
  assert.deepEqual(checkSchoolEmail(`${'a.'.repeat(200_000)}b@stu.gbchur.ch`), { ok: false, problem: 'format' });
  assert.deepEqual(checkSchoolEmail('x'.repeat(300)), { ok: false, problem: 'format' });
});

test('jede Fehlermeldung nennt die erlaubte Domain', () => {
  for (const text of Object.values(SCHOOL_EMAIL_ERRORS)) assert.match(text, /@stu\.gbchur\.ch/);
});
