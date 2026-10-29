// Anmeldung mit Better Auth 1.7.14 (Verhalten in der Abklärung zu Schritt 3 geprüft):
// - Magic Link nur für Schuladressen. Der Link führt auf eine eigene Bestätigungsseite; erst
//   der Klick auf «Sign in» löst das Token ein (Link-Scanner von Microsoft 365 öffnen Links vorab).
// - Gastmodus über das Plugin anonymous; beim Login im selben Browser gehen die Gast-Daten mit.
// - Rate-Limit pro IP so hoch, dass eine Klasse hinter einer Schul-IP durchkommt; dazu
//   höchstens 3 Links pro Adresse in 15 Minuten.
// - Datensparsam: Sessions speichern weder IP noch Browserkennung; Telemetrie ist aus.
import { betterAuth } from 'better-auth';
import { APIError, createAuthMiddleware } from 'better-auth/api';
import { getMigrations } from 'better-auth/db/migration';
import { toNodeHandler } from 'better-auth/node';
import { anonymous } from 'better-auth/plugins/anonymous';
import { magicLink } from 'better-auth/plugins/magic-link';
import { checkSchoolEmail } from '../shared/school-email.js';

/** Better Auth liest die Client-IP nur aus Headern; der Server setzt diesen aus der Verbindung. */
export const CLIENT_IP_HEADER = 'x-studymate-client-ip';
export const LINK_VALID_SECONDS = 600;
const CLASS_LIMIT = { window: 60, max: 60 };
const LINKS_PER_ADDRESS = { max: 3, windowMs: 15 * 60_000 };

/**
 * @typedef {object} AuthOptions
 * @property {import('node:sqlite').DatabaseSync} db
 * @property {string} origin z. B. http://127.0.0.1:4100
 * @property {string[]} trustedOrigins
 * @property {string} secret
 * @property {import('./mailer.js').Mailer} mailer
 * @property {(guestId: string, userId: string) => void} onGuestLinked
 */

/**
 * Richtet die Anmeldung ein: zuerst die Tabellen (vor betterAuth(), sonst meldet Better Auth
 * ein abweichendes Schema), dann die Instanz und der Node-Handler für /api/auth/*.
 * @param {AuthOptions} options
 */
export async function createAuth({ db, origin, trustedOrigins, secret, mailer, onGuestLinked }) {
  /** @type {Map<string, number[]>} Zeitpunkte der letzten Links pro Adresse (im Speicher) */
  const linksPerAddress = new Map();

  const config = {
    appName: 'StudyMate',
    baseURL: origin,
    secret,
    database: db,
    trustedOrigins,
    telemetry: { enabled: false },
    logger: { level: /** @type {const} */ ('warn') },
    advanced: { ipAddress: { ipAddressHeaders: [CLIENT_IP_HEADER] } },
    rateLimit: {
      // Standard wäre nur im Betrieb (NODE_ENV=production) aktiv
      enabled: true,
      customRules: {
        '/sign-in/magic-link': CLASS_LIMIT,
        '/magic-link/verify': CLASS_LIMIT,
        '/sign-in/anonymous': CLASS_LIMIT,
      },
    },
    user: {
      // Rückhalt hinter der Domain-Sperre: Konten nur für Schuladressen, Gäste ausgenommen
      validateUserInfo: async (/** @type {{ user: { email?: string | null }, source: { method: string } }} */ { user, source }) => {
        if (source.method === 'anonymous') return undefined;
        if (!checkSchoolEmail(String(user.email ?? '')).ok) {
          return { error: 'domain_not_allowed', errorDescription: 'Only school addresses can sign in.' };
        }
        return undefined;
      },
    },
    databaseHooks: {
      session: {
        create: {
          // Keine IP und keine Browserkennung speichern (das Rate-Limit nutzt den Header direkt)
          before: async (/** @type {Record<string, unknown>} */ session) => ({ data: { ...session, ipAddress: null, userAgent: null } }),
        },
      },
    },
    hooks: {
      // Früh ablehnen: keine Mail an fremde Adressen, höchstens 3 Links pro Adresse in 15 Minuten
      before: createAuthMiddleware(async (ctx) => {
        if (ctx.path !== '/sign-in/magic-link') return;
        const check = checkSchoolEmail(String(ctx.body?.email ?? ''));
        if (!check.ok) {
          throw new APIError('BAD_REQUEST', { message: 'Only school addresses can sign in.', code: 'DOMAIN_NOT_ALLOWED' });
        }
        const now = Date.now();
        const recent = (linksPerAddress.get(check.email) ?? []).filter((at) => now - at < LINKS_PER_ADDRESS.windowMs);
        if (recent.length >= LINKS_PER_ADDRESS.max) {
          throw new APIError('TOO_MANY_REQUESTS', { message: 'Too many sign-in links for this address.', code: 'ADDRESS_RATE_LIMITED' });
        }
        recent.push(now);
        linksPerAddress.set(check.email, recent);
      }),
    },
    plugins: [
      magicLink({
        expiresIn: LINK_VALID_SECONDS,
        storeToken: 'hashed',
        sendMagicLink: async ({ email, token }) => {
          // Token im Fragment (#): Es geht nie an den Server, ein Scanner verbraucht nichts
          const url = `${origin}/login/confirm#token=${encodeURIComponent(token)}`;
          await mailer.sendSignInLink({ email: email.trim().toLowerCase(), url });
        },
      }),
      anonymous({
        // Läuft beim Login mit Gast-Cookie, bevor Better Auth den Gast löscht. Darf nie werfen.
        onLinkAccount: async ({ anonymousUser, newUser }) => {
          onGuestLinked(anonymousUser.user.id, newUser.user.id);
        },
      }),
    ],
  };

  const { runMigrations } = await getMigrations(config);
  await runMigrations();
  const auth = betterAuth(config);
  return { auth, handler: toNodeHandler(auth) };
}
