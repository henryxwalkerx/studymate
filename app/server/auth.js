// Anmeldung mit Better Auth 1.7.14 (Verhalten in der Abklärung zu Schritt 3 geprüft):
// - E-Mail und Passwort (seit 13.12.2026 der Weg auf der Anmeldeseite): jede Adresse, keine
//   Bestätigungsmail. Antworten ohne Session-Token.
// - Passwort vergessen (seit 17.12.2026): Link zum Zurücksetzen über den Mailer, Token im
//   Fragment (#token=…) und nur gehasht gespeichert, 30 Minuten gültig, einmalig. Die Antwort
//   verrät nie, ob es ein Konto gibt. Nach dem Zurücksetzen sind alle Sessions des Kontos beendet.
// - Magic Link nur für Schuladressen. Der Link führt auf eine eigene Bestätigungsseite; erst
//   der Klick auf «Sign in» löst das Token ein (Link-Scanner von Microsoft 365 öffnen Links vorab).
// - Gastmodus über das Plugin anonymous; beim Login im selben Browser gehen die Gast-Daten mit.
// - Rate-Limit pro IP so hoch, dass eine Klasse hinter einer Schul-IP durchkommt; dazu
//   höchstens 3 Links pro Adresse in 15 Minuten (gezählt wird nur, was wirklich verschickt wird).
// - Passwort-Versuche: höchstens 10 falsche pro Adresse und IP in 15 Minuten (limits.js).
// - Wer mit Konto angemeldet ist, wird nie still zum Gast.
// Weitere Riegel (nur eigene Seiten, Body-Grenze, Einlösen nur per fetch) stehen in server.js.
// - Datensparsam: Sessions speichern weder IP noch Browserkennung; Telemetrie ist aus.
import { betterAuth } from 'better-auth';
import { APIError, createAuthMiddleware, getSessionFromCtx, isAPIError } from 'better-auth/api';
import { getMigrations } from 'better-auth/db/migration';
import { toNodeHandler } from 'better-auth/node';
import { anonymous } from 'better-auth/plugins/anonymous';
import { magicLink } from 'better-auth/plugins/magic-link';
import { PASSWORD_MAX, PASSWORD_MIN, checkEmail } from '../shared/email.js';
import { checkSchoolEmail } from '../shared/school-email.js';
import { createPasswordLimit } from './limits.js';
import { safeLogText } from './log-safe.js';
import { deleteResetToken, deleteResetTokensOf, deleteSignInLink } from './sign-in-links.js';

/** Better Auth liest die Client-IP nur aus Headern; der Server setzt diesen aus der Verbindung. */
export const CLIENT_IP_HEADER = 'x-studymate-client-ip';
export const LINK_VALID_SECONDS = 600;
/** So lange gilt ein Link zum Zurücksetzen des Passworts (Mails kommen manchmal verzögert) */
export const RESET_VALID_SECONDS = 1800;
/** Präfix, unter dem Better Auth die Tokens zum Zurücksetzen in «verification» ablegt */
const RESET_PREFIX = 'reset-password:';
const CLASS_LIMIT = { window: 60, max: 60 };
const LINKS_PER_ADDRESS = { max: 3, windowMs: 15 * 60_000 };
/** Anmelden und Registrieren mit Passwort, Link zum Zurücksetzen anfordern (gleiche Adressregel) */
const PASSWORD_PATHS = new Set(['/sign-in/email', '/sign-up/email']);
const EMAIL_CHECKED_PATHS = new Set([...PASSWORD_PATHS, '/request-password-reset']);

/**
 * @typedef {object} AuthOptions
 * @property {import('node:sqlite').DatabaseSync} db
 * @property {string} origin z. B. http://127.0.0.1:4100
 * @property {string[]} trustedOrigins
 * @property {string} secret
 * @property {import('./mailer.js').Mailer} mailer
 * @property {(guestId: string, userId: string) => void} onGuestLinked
 * @property {number} [classLimit] Anmelde-Anfragen pro Minute und IP (Standard 60). Nur die
 *   Browser-Prüfung setzt ihn höher: Dort kommen alle Tests von 127.0.0.1 und legen viele Gäste an
 */

/**
 * Richtet die Anmeldung ein: zuerst die Tabellen (vor betterAuth(), sonst meldet Better Auth
 * ein abweichendes Schema), dann die Instanz und der Node-Handler für /api/auth/*.
 * @param {AuthOptions} options
 */
export async function createAuth({ db, origin, trustedOrigins, secret, mailer, onGuestLinked, classLimit = CLASS_LIMIT.max }) {
  if (!Number.isSafeInteger(classLimit) || classLimit < 1) throw new Error('classLimit: ganze Zahl ab 1');
  const classRule = { window: CLASS_LIMIT.window, max: classLimit };
  /** @type {Map<string, number[]>} Zeitpunkte der letzten Anmeldelinks pro Adresse (im Speicher) */
  const linksPerAddress = new Map();
  /** @type {Map<string, number[]>} dasselbe für Links zum Zurücksetzen des Passworts */
  const resetsPerAddress = new Map();
  let lastPrune = 0;
  const passwordLimit = createPasswordLimit();

  /**
   * Links an diese Adresse im laufenden Fenster. Räumt höchstens einmal pro Minute alte Adressen
   * weg, damit die Listen nicht wachsen.
   * @param {string} address
   * @param {Map<string, number[]>} [counts]
   */
  const recentLinks = (address, counts = linksPerAddress) => {
    const now = Date.now();
    const fresh = (/** @type {number} */ at) => now - at < LINKS_PER_ADDRESS.windowMs;
    if (now - lastPrune > 60_000) {
      lastPrune = now;
      for (const map of [linksPerAddress, resetsPerAddress]) {
        for (const [key, times] of map) if (!times.some(fresh)) map.delete(key);
      }
    }
    return (counts.get(address) ?? []).filter(fresh);
  };

  /**
   * Link zum Zurücksetzen verschicken. Wirft nie: Ein Fehler gäbe nur bei bestehenden Konten eine
   * andere Antwort und verriete so, welche Adressen ein Konto haben. Was nicht verschickt wird,
   * wird gelöscht.
   * @param {{ user: { email: string, isAnonymous?: boolean | null }, token: string }} data
   */
  const sendResetLink = async ({ user, token }) => {
    const address = user.email.trim().toLowerCase();
    const discard = () => deleteResetToken(db, `${RESET_PREFIX}${token}`);
    // Gäste haben kein Passwort und keine echte Adresse
    if (user.isAnonymous) return discard();
    const recent = recentLinks(address, resetsPerAddress);
    if (recent.length >= LINKS_PER_ADDRESS.max) {
      console.error('[auth] Zu viele Links zum Zurücksetzen für eine Adresse; nicht verschickt.');
      return discard();
    }
    const sentAt = Date.now();
    recent.push(sentAt);
    resetsPerAddress.set(address, recent);
    // Token im Fragment (#): Es geht nie an den Server, ein Scanner verbraucht nichts
    const url = `${origin}/login/reset#token=${encodeURIComponent(token)}`;
    // Nicht auf den Versand warten: Die Antwortzeit verriete sonst, ob es das Konto gibt
    void (async () => {
      try {
        await mailer.sendPasswordResetLink({ email: address, url });
      } catch (error) {
        console.error('[auth] Link zum Zurücksetzen nicht verschickt:', safeLogText(error));
        const index = recent.indexOf(sentAt);
        if (index >= 0) recent.splice(index, 1);
        try {
          discard();
        } catch {
          // StudyMate wurde inzwischen beendet (Datenbank zu); der Link läuft von selbst ab
        }
      }
    })();
  };
  const tooManyLinks = () => new APIError('TOO_MANY_REQUESTS', {
    message: 'Too many sign-in links for this address.', code: 'ADDRESS_RATE_LIMITED',
  });

  const config = {
    appName: 'StudyMate',
    baseURL: origin,
    secret,
    database: db,
    trustedOrigins,
    telemetry: { enabled: false },
    // API-Fehler werden zu Antworten, ohne dass Better Auth sie roh ins Terminal schreibt; andere
    // Fehler landen im catch von server.js (dort entschärft geloggt)
    onAPIError: { throw: true },
    // Diese Antworten enthalten das Session-Token; StudyMate fragt den Status über /api/session
    // Was StudyMate nicht benutzt, ist abgeschaltet (z. B. update-user: Gäste könnten sonst Namen
    // und Bild setzen). Benutzt werden: sign-in/magic-link, magic-link/verify, sign-in/anonymous,
    // delete-anonymous-user, sign-in/email, sign-up/email, request-password-reset, reset-password
    // (nur POST; die Weiterleitung GET /reset-password/:token braucht StudyMate nicht), sign-out
    // und /error (Rückfall von Better Auth)
    disabledPaths: [
      '/get-session', '/list-sessions', '/update-user', '/update-session', '/change-email', '/change-password',
      '/set-password', '/delete-user', '/delete-user/callback', '/list-accounts', '/account-info', '/revoke-session',
      '/revoke-sessions', '/revoke-other-sessions', '/link-social', '/unlink-account', '/get-access-token', '/refresh-token',
      '/sign-in/social', '/callback/:id', '/reset-password/:token', '/verify-email', '/send-verification-email', '/ok',
    ],
    logger: {
      level: /** @type {const} */ ('warn'),
      // Better Auth gibt Eingaben roh aus (z. B. «Invalid callbackURL: …»): erst entschärfen
      log: (/** @type {string} */ level, /** @type {string} */ message, /** @type {unknown[]} */ ...args) => {
        console.error(`[auth] ${level}: ${safeLogText(message)}`, ...args.map(safeLogText));
      },
    },
    // Kein Bestätigen der Adresse; Zurücksetzen per Link über den Mailer
    emailAndPassword: {
      enabled: true,
      minPasswordLength: PASSWORD_MIN,
      maxPasswordLength: PASSWORD_MAX,
      autoSignIn: true,
      requireEmailVerification: false,
      sendResetPassword: sendResetLink,
      resetPasswordTokenExpiresIn: RESET_VALID_SECONDS,
      // Wer das Passwort zurücksetzt, meldet damit auch alle anderen Geräte ab
      revokeSessionsOnPasswordReset: true,
      // Better Auth löscht nur den benutzten Link: Weitere angeforderte Links des Kontos verfallen
      // hier (value ist die Nutzer-ID; Anmeldelinks speichern JSON und bleiben)
      onPasswordReset: async (/** @type {{ user: { id: string, email: string } }} */ { user }) => {
        deleteResetTokensOf(db, user.id);
        passwordLimit.reset(user.email);
      },
    },
    // Tokens zum Zurücksetzen nur gehasht speichern (die Anmeldelinks hasht das Plugin selbst)
    verification: { storeIdentifier: { default: /** @type {const} */ ('plain'), overrides: { [RESET_PREFIX]: /** @type {const} */ ('hashed') } } },
    advanced: { ipAddress: { ipAddressHeaders: [CLIENT_IP_HEADER] } },
    rateLimit: {
      // Standard wäre nur im Betrieb (NODE_ENV=production) aktiv
      enabled: true,
      customRules: {
        '/sign-in/magic-link': classRule,
        '/magic-link/verify': classRule,
        '/sign-in/anonymous': classRule,
        '/sign-in/email': classRule,
        '/sign-up/email': classRule,
        '/request-password-reset': classRule,
        '/reset-password': classRule,
      },
    },
    user: {
      // Rückhalt hinter den Hooks: Passwort-Konten mit jeder gültigen Adresse, Magic Links nur für
      // Schuladressen, Gäste ausgenommen
      validateUserInfo: async (/** @type {{ user: { email?: string | null }, source: { method: string } }} */ { user, source }) => {
        if (source.method === 'anonymous') return undefined;
        if (source.method === 'email-password') {
          return checkEmail(String(user.email ?? '')).ok ? undefined : { error: 'invalid_email', errorDescription: 'Invalid email address.' };
        }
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
      before: createAuthMiddleware(async (ctx) => {
        if (ctx.path === '/sign-in/anonymous') {
          // Ein Konto wird nicht still zum Gast (veralteter Tab, Status noch nicht geladen)
          const current = await getSessionFromCtx(ctx, { disableRefresh: true });
          if (current && !current.user.isAnonymous) {
            throw new APIError('BAD_REQUEST', { message: 'Already signed in.', code: 'ALREADY_SIGNED_IN' });
          }
          return;
        }
        if (EMAIL_CHECKED_PATHS.has(ctx.path)) {
          // Dieselbe Regel wie im Browser; Better Auth speichert die Adresse dann klein geschrieben
          const check = typeof ctx.body?.email === 'string' ? checkEmail(ctx.body.email) : null;
          if (!check?.ok) throw new APIError('BAD_REQUEST', { message: 'Invalid email address.', code: 'INVALID_EMAIL' });
          if (ctx.body.email !== check.email) throw new APIError('BAD_REQUEST', { message: 'Invalid email address.', code: 'INVALID_EMAIL' });
          // Gilt auch für Adressen ohne Konto: Die Antwort verrät nicht, welche es gibt
          if (ctx.path === '/sign-in/email' && !passwordLimit.begin(check.email, ctx.headers?.get(CLIENT_IP_HEADER) ?? '')) {
            throw new APIError('TOO_MANY_REQUESTS', { message: 'Too many attempts for this address.', code: 'PASSWORD_RATE_LIMITED' });
          }
          return;
        }
        if (ctx.path !== '/sign-in/magic-link') return;
        // Früh ablehnen: keine Mail an fremde Adressen. Das Limit pro Adresse wird hier nur
        // geprüft; zählen darf erst der Versand, sonst sperren ungültige Anfragen fremde Adressen.
        const email = ctx.body?.email;
        const check = typeof email === 'string' ? checkSchoolEmail(email) : null;
        if (!check?.ok) {
          throw new APIError('BAD_REQUEST', { message: 'Only school addresses can sign in.', code: 'DOMAIN_NOT_ALLOWED' });
        }
        if (recentLinks(check.email).length >= LINKS_PER_ADDRESS.max) throw tooManyLinks();
      }),
      // Gast angelegt oder mit Passwort angemeldet: Die Antwort enthielte das Session-Token; der
      // Browser braucht nur das Cookie
      after: createAuthMiddleware(async (ctx) => {
        if (ctx.path !== '/sign-in/anonymous' && !PASSWORD_PATHS.has(ctx.path)) return undefined;
        if (isAPIError(ctx.context.returned)) return undefined;
        if (ctx.path === '/sign-in/email') passwordLimit.succeeded(String(ctx.body?.email), ctx.headers?.get(CLIENT_IP_HEADER) ?? '');
        return ctx.json({ ok: true });
      }),
    },
    plugins: [
      magicLink({
        expiresIn: LINK_VALID_SECONDS,
        storeToken: 'hashed',
        sendMagicLink: async ({ email, token }) => {
          // Läuft nach Origin-, CSRF- und Formatprüfung: erst jetzt zählt der Link. Better Auth hat
          // ihn schon gespeichert; was nicht verschickt wird, wird wieder gelöscht (samt Adresse).
          const address = email.trim().toLowerCase();
          const recent = recentLinks(address);
          if (recent.length >= LINKS_PER_ADDRESS.max) {
            deleteSignInLink(db, token);
            throw tooManyLinks();
          }
          const sentAt = Date.now();
          recent.push(sentAt);
          linksPerAddress.set(address, recent);
          // Token im Fragment (#): Es geht nie an den Server, ein Scanner verbraucht nichts
          const url = `${origin}/login/confirm#token=${encodeURIComponent(token)}`;
          try {
            await mailer.sendSignInLink({ email: address, url });
          } catch (error) {
            // Nicht verschickt: zählt nicht
            const times = linksPerAddress.get(address) ?? [];
            const index = times.indexOf(sentAt);
            if (index >= 0) times.splice(index, 1);
            deleteSignInLink(db, token);
            throw error;
          }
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
