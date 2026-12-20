// Startet StudyMate für API-Tests: freier Port, eigene Temp-Datenbank, Test-Secret und ein
// Mailer, der die Links nur sammelt. Echte Daten werden nie berührt.
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { readConfig } from '../../server/config.js';
import { saveModule } from '../../server/modules/store.js';
import { startServer } from '../../server.js';
import { MODULE_901 } from '../fixtures/module-901.js';

export const TEST_SECRET = 'test-secret-only-for-automated-tests-0123456789';

/** Adressen mit diesem Anfang lassen den Test-Mailer scheitern (Fehlerpfad beim Versand) */
export const FAILING_MAIL_PREFIX = 'mailer.fails.';

/**
 * @param {{ catalogFile?: string, random?: () => number, ai?: import('../../server/ai/client.js').Ai | null,
 *   aiSettings?: Partial<import('../../server/ai/exercises.js').AiSettings>, startJobs?: boolean,
 *   env?: Record<string, string>, mailer?: import('../../server/mailer.js').Mailer }} [options]
 *   catalogFile: anderer Katalog (z. B. ein fehlender); random: fester Zufall fürs Üben; ai: KI-Ersatz
 *   mit aufgezeichneten Antworten (ohne Angabe: keine KI, nie ein echter Aufruf); aiSettings: Schalter
 *   und Budget; startJobs false: Jobs laufen nur über kick() und drain(); mailer: statt des sammelnden;
 *   env: weitere Einstellungen
 * @returns {Promise<{ port: number, origin: string, dir: string, sent: Array<{ email: string, url: string }>,
 *   resets: Array<{ email: string, url: string }>, app: Awaited<ReturnType<typeof startServer>>, stop: () => Promise<void> }>}
 */
export async function startTestServer({
  catalogFile = path.join(import.meta.dirname, '..', 'fixtures', 'catalog.json'), random, ai, aiSettings, startJobs, mailer, env,
} = {}) {
  const dir = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'studymate-test-'));
  const config = readConfig({
    STUDYMATE_PORT: '0',
    STUDYMATE_DB: path.join(dir, 'test.db'),
    BETTER_AUTH_SECRET: TEST_SECRET,
    STUDYMATE_CATALOG: catalogFile,
    ...env,
  });
  /** @type {Array<{ email: string, url: string }>} */
  const sent = [];
  /** @type {Array<{ email: string, url: string }>} Links zum Zurücksetzen des Passworts */
  const resets = [];
  const app = await startServer(config, {
    random,
    // Ohne Angabe ausdrücklich keine KI: Tests rufen die Claude API nie wirklich auf
    ai: ai ?? null,
    // Modulfragen per KI sind im Betrieb aus; die Tests dafür schalten sie hier ein
    aiSettings: { moduleExercises: true, ...aiSettings },
    ...(startJobs === undefined ? {} : { startJobs }),
    mailer: mailer ?? {
      delivery: 'terminal',
      sendSignInLink: async (message) => {
        if (message.email.startsWith(FAILING_MAIL_PREFIX)) throw new Error('Testmailer: Versand gescheitert');
        sent.push(message);
      },
      sendPasswordResetLink: async (message) => {
        if (message.email.startsWith(FAILING_MAIL_PREFIX)) throw new Error('Testmailer: Versand gescheitert');
        resets.push(message);
      },
    },
  });
  // Synthetisches Modul 901 als «vorbereitet» anlegen (902 bleibt ohne Beschreibung)
  saveModule(app.db, MODULE_901, { sourceFile: 'module-901.js', sourceSha256: 'test' });
  const address = app.server.address();
  const port = typeof address === 'object' && address ? address.port : 0;
  return {
    port,
    origin: app.origin,
    dir,
    sent,
    resets,
    app,
    stop: () => new Promise((resolve) => {
      app.server.closeAllConnections();
      app.server.close(() => {
        fs.rmSync(dir, { recursive: true, force: true });
        resolve(undefined);
      });
    }),
  };
}

/**
 * HTTP-Anfrage mit rohem Pfad und frei wählbaren Headern; Cookies werden mitgegeben.
 * @param {number} port
 * @param {string} method
 * @param {string} rawPath
 * @param {{ headers?: Record<string, string>, body?: string | Buffer }} [options]
 * @returns {Promise<{ status: number, headers: http.IncomingHttpHeaders, text: string, json: any }>}
 */
export function request(port, method, rawPath, { headers = {}, body } = {}) {
  // Wie ein Browser bei fetch mit Text-Body: Content-Length statt chunked (der Server lehnt chunked ab)
  const sized = body !== undefined && !Object.keys(headers).some((name) => /^(content-length|transfer-encoding)$/i.test(name));
  const finalHeaders = sized ? { ...headers, 'Content-Length': String(Buffer.byteLength(body)) } : headers;
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, method, path: rawPath, headers: finalHeaders }, (res) => {
      /** @type {Buffer[]} */
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let json = null;
        try {
          json = JSON.parse(text);
        } catch {
          // keine JSON-Antwort
        }
        resolve({ status: res.statusCode ?? 0, headers: res.headers, text, json });
      });
    });
    req.on('error', reject);
    if (body !== undefined) req.write(body);
    req.end();
  });
}

/**
 * Liest die Cookies einer Antwort als Cookie-Header für die nächste Anfrage.
 * @param {http.IncomingHttpHeaders} headers
 * @param {string} [previous]
 */
export function cookiesFrom(headers, previous = '') {
  /** @type {Map<string, string>} */
  const jar = new Map(previous.split('; ').filter(Boolean).map((pair) => /** @type {[string, string]} */ (pair.split(/=(.*)/s).slice(0, 2))));
  for (const cookie of headers['set-cookie'] ?? []) {
    const [pair, ...attributes] = cookie.split(';');
    const [name, value] = pair.split(/=(.*)/s);
    const expired = attributes.some((a) => /^\s*max-age=0\s*$/i.test(a));
    if (expired || value === '') jar.delete(name.trim());
    else jar.set(name.trim(), value);
  }
  return [...jar].map(([name, value]) => `${name}=${value}`).join('; ');
}
