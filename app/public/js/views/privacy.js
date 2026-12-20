// Datenschutz (Plan Schritt 12): was StudyMate speichert, wohin Inhalte gehen, was man selbst
// tun kann. Nur Tatsachen dieses Codes; was noch nicht entschieden ist (Betrieb, Verantwortung,
// F13), steht offen da. Ob dieser Server die KI nutzt, kommt live vom Server.
import { html, renderHtml } from '../html.js';

export const title = 'Privacy';

/**
 * @param {HTMLElement} root
 */
export function show(root) {
  const controller = new AbortController();
  renderHtml(root, html`
    <div class="page module-page privacy-page">
      <h1 class="display-title module-title" tabindex="-1">Privacy</h1>
      <p class="lead">StudyMate is a school project and still in development. This page doesn't name a contact for questions about
        your data yet.</p>

      <section class="panel" aria-labelledby="privacy-stored">
        <h2 class="panel-title" id="privacy-stored">What StudyMate stores</h2>
        <ul class="privacy-list">
          <li><strong>Your account:</strong> your email address, your password (stored only as a one-way hash, never readable) and your sign-in sessions. StudyMate doesn't store
            your IP address or browser details with a session.</li>
          <li><strong>As a guest:</strong> an anonymous account for this browser. It stays usable as long as you open StudyMate
            at least once a week; guests without an active session are deleted once they're 30 days old.</li>
          <li><strong>Your learning:</strong> the modules you opened, your test dates, your practice rounds and answers, and
            your progress.</li>
          <li><strong>Your worksheets:</strong> the files you upload, their text and the questions written from them. Only
            you can see them. StudyMate deletes the original file at the latest once it has written the questions from it.</li>
          <li><strong>Reports</strong> you send about a question.</li>
          <li><strong>In this browser:</strong> your colour theme, and an answer that couldn't be sent yet until it's sent.</li>
        </ul>
        <p class="privacy-mail" hidden>If you reset your password, this server sends you the link through an email provider.
          The provider processes your email address and the email.</p>
        <p>There's no tracking, no advertising and no content from other websites.</p>
      </section>

      <section class="panel" aria-labelledby="privacy-ai">
        <h2 class="panel-title" id="privacy-ai">AI</h2>
        <p>To write questions from a worksheet you upload, StudyMate can send its content (text and images) and the official
          learning objectives of the module to the Claude API of Anthropic in the USA. Your email address and your answers
          are not sent.</p>
        <p class="privacy-ai-state" role="status">Checking whether this server uses the AI…</p>
      </section>

      <section class="panel" aria-labelledby="privacy-rights">
        <h2 class="panel-title" id="privacy-rights">What you can do</h2>
        <ul class="privacy-list">
          <li><strong>Download my data</strong> (in the account menu) gives you everything StudyMate stores about you as a
            JSON file.</li>
          <li><strong>Delete my account</strong> deletes your account with your modules, progress, worksheets and reports.
            As a guest, <strong>Leave guest mode</strong> does the same.</li>
          <li>You can delete each worksheet on its own at any time.</li>
          <li>The public server makes a backup every night and keeps it for up to 14 days. What you delete disappears from
            the backups after that.</li>
        </ul>
      </section>
      <p class="module-actions"><a class="text-link" href="/">Start page</a></p>
    </div>
  `);
  const state = /** @type {HTMLElement} */ (root.querySelector('.privacy-ai-state'));
  const mail = /** @type {HTMLElement} */ (root.querySelector('.privacy-mail'));
  void (async () => {
    try {
      const res = await fetch('/api/session', { cache: 'no-store', credentials: 'same-origin', signal: controller.signal });
      if (!res.ok) throw new Error(`Status ${res.status}`);
      const session = /** @type {{ mailDelivery?: string, features?: { exercises?: boolean, sheets?: boolean } }} */ (await res.json());
      mail.hidden = session.mailDelivery !== 'email';
      state.textContent = session.features?.exercises || session.features?.sheets
        ? 'This server uses the AI.'
        : "This server doesn't use the AI at the moment: nothing is sent to Anthropic.";
    } catch {
      if (!controller.signal.aborted) state.textContent = "StudyMate can't be reached, so it's unclear whether this server uses the AI.";
    }
  })();
  return () => controller.abort();
}
