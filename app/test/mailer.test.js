// Echter Mailversand (SMTP), ohne je eine Verbindung aufzubauen: Einstellungen, Inhalt der Mails,
// Tagesgrenze, Fehler ohne Adresse und Link, Antwort ohne Warten auf den Versand.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readConfig } from '../server/config.js';
import { MAILS_PER_DAY, createSmtpMailer, smtpOptions } from '../server/mailer.js';
import { authClient, captureConsole } from './helpers/auth-client.js';
import { request, startTestServer } from './helpers/test-server.js';

const ENV = { STUDYMATE_SMTP_HOST: 'smtp.example.com', STUDYMATE_SMTP_USER: 'studymate@example.com', STUDYMATE_SMTP_PASS: 'geheim-nur-im-test' };
const SMTP = { host: 'smtp.example.com', port: 465, user: 'studymate@example.com', pass: 'geheim-nur-im-test', from: 'studymate@example.com' };
const URL_RESET = 'https://studymate.example/login/reset#token=abc123';

/** @param {(mail: any) => Promise<unknown>} [sendMail] */
function fakeTransport(sendMail = async () => ({})) {
  /** @type {any[]} */
  const mails = [];
  return {
    mails,
    sendMail: async (/** @type {any} */ mail) => {
      mails.push(mail);
      return sendMail(mail);
    },
    verify: async () => true,
  };
}

test('readConfig: Mailanbieter ganz oder gar nicht; Meldungen nennen nie das Passwort', () => {
  assert.equal(readConfig({}).smtp, null);
  assert.equal(readConfig({ STUDYMATE_SMTP_HOST: '', STUDYMATE_SMTP_USER: '', STUDYMATE_SMTP_PASS: '' }).smtp, null);
  assert.deepEqual(readConfig(ENV).smtp, SMTP);
  assert.equal(readConfig({ ...ENV, STUDYMATE_SMTP_PORT: '587' }).smtp?.port, 587);
  assert.equal(readConfig({ ...ENV, STUDYMATE_SMTP_FROM: 'noreply@studymate.example' }).smtp?.from, 'noreply@studymate.example');
  for (const name of Object.keys(ENV)) {
    assert.throws(() => readConfig({ ...ENV, [name]: '' }), (/** @type {Error} */ error) => error.message.includes(name) && !error.message.includes('geheim'), name);
  }
  for (const port of ['abc', '-1', '70000', '1.5']) assert.throws(() => readConfig({ ...ENV, STUDYMATE_SMTP_PORT: port }), /STUDYMATE_SMTP_PORT/, port);
  assert.throws(() => readConfig({ ...ENV, STUDYMATE_SMTP_USER: 'kein-mail' }), /Absenderadresse/);
});

test('Verbindung immer verschlüsselt: 465 mit TLS, sonst STARTTLS Pflicht', () => {
  const direct = smtpOptions(SMTP);
  assert.equal(direct.secure, true);
  const startTls = smtpOptions({ ...SMTP, port: 587 });
  assert.equal(startTls.secure, false);
  assert.equal(startTls.requireTLS, true);
});

test('Mail zum Zurücksetzen: ein Empfänger, Absender, Link und Frist in Text und HTML', async () => {
  const transport = fakeTransport();
  const mailer = createSmtpMailer(SMTP, { transport });
  assert.equal(mailer.delivery, 'email');
  await mailer.sendPasswordResetLink({ email: 'a.b@example.com', url: URL_RESET });
  await mailer.sendSignInLink({ email: 'a.b@example.com', url: 'https://studymate.example/login/confirm#token=x' });
  const [reset, signIn] = transport.mails;
  assert.deepEqual(reset.to, { name: '', address: 'a.b@example.com' });
  assert.deepEqual(reset.from, { name: 'StudyMate', address: SMTP.from });
  assert.ok(reset.text.includes(URL_RESET));
  assert.ok(reset.html.includes(`href="${URL_RESET}"`));
  assert.match(reset.text, /30 minutes/);
  assert.match(signIn.text, /10 minutes/);
});

test('Fehler des Anbieters: nur Code, weder Adresse noch Link', async () => {
  const transport = fakeTransport(async () => {
    throw Object.assign(new Error(`550 <a.b@example.com> rejected ${URL_RESET}`), { code: 'EENVELOPE', responseCode: 550 });
  });
  await assert.rejects(createSmtpMailer(SMTP, { transport }).sendPasswordResetLink({ email: 'a.b@example.com', url: URL_RESET }),
    { message: 'Mailversand gescheitert (EENVELOPE, 550)' });
});

test('Tagesgrenze: danach keine Mail mehr, nach 24 Stunden wieder', async () => {
  let time = 0;
  const transport = fakeTransport();
  const mailer = createSmtpMailer(SMTP, { transport, now: () => time });
  const send = () => mailer.sendPasswordResetLink({ email: 'a.b@example.com', url: URL_RESET });
  for (let i = 0; i < MAILS_PER_DAY; i++) await send();
  await assert.rejects(send(), /gestoppt/);
  assert.equal(transport.mails.length, MAILS_PER_DAY);
  time = 24 * 60 * 60_000;
  await send();
  assert.equal(transport.mails.length, MAILS_PER_DAY + 1);
});

test('Passwort vergessen: Die Antwort wartet nicht auf den Versand; scheitert er später, ist das Token weg', async () => {
  /** @type {(error: Error) => void} */
  let fail = () => {};
  const server = await startTestServer({
    mailer: {
      delivery: 'email',
      sendSignInLink: async () => {},
      sendPasswordResetLink: () => new Promise((_resolve, reject) => {
        fail = reject;
      }),
    },
  });
  try {
    const { sameOrigin } = authClient(() => server);
    const post = (/** @type {string} */ route, /** @type {unknown} */ body) => request(server.port, 'POST', `/api/auth${route}`, { headers: sameOrigin(), body: JSON.stringify(body) });
    const rows = () => Number(server.app.db.prepare('SELECT count(*) AS n FROM verification').get()?.n);
    assert.equal((await post('/sign-up/email', { email: 'langsam@example.com', password: 'altes-passwort', name: 'l' })).status, 200);
    // Wartete die Antwort auf den Mailer, käme sie nie
    assert.equal((await post('/request-password-reset', { email: 'langsam@example.com' })).status, 200);
    assert.equal(rows(), 1);
    const lines = await captureConsole(async () => {
      fail(new Error('zu spät'));
      await new Promise((resolve) => setImmediate(resolve));
    });
    assert.equal(rows(), 0);
    assert.ok(lines.some((line) => line.includes('nicht verschickt')), lines.join('\n'));
  } finally {
    await server.stop();
  }
});
