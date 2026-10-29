// Modul-Dashboard: offizielle Handlungsziele im Originalwortlaut (Deutsch), Prüfungsdatum und
// Quelle. Solange das Laden dauert, steht «Looking up M123» da; künstliche Wartezeiten gibt es
// nicht. Was StudyMate noch nicht kann (Übungen, Fortschritt), zeigt die Seite nicht an.
import { examDateRange, isValidExamDate } from '../../../shared/exam-date.js';
import { moduleLabel } from '../../../shared/modules.js';
import { html, renderHtml } from '../html.js';

export const title = 'Module';

const OPENS_NEW_TAB = html`<span class="visually-hidden"> (opens in a new tab)</span>`;
// In jedem Zustand gleich oben, damit die Überschrift beim Wechsel nicht springt
const BACK_LINK = html`<a class="back-link" href="/">Start page</a>`;

/**
 * @typedef {object} ModuleLookup
 * @property {string} number
 * @property {'ready' | 'not_prepared' | 'not_in_pilot' | 'unknown'} state
 * @property {string | null} officialUrl
 * @property {string | null} catalogTitle
 * @property {{ title: string, versionLabel: string, published: string | null, objectives: Array<{ number: number, text: string }> } | null} module
 * @property {boolean} canSave
 * @property {string | null} examDate
 */

/**
 * @param {string} isoDate JJJJ-MM-TT
 */
export function formatDate(isoDate) {
  return new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' })
    .format(new Date(`${isoDate}T00:00:00Z`));
}

/**
 * Ersetzt den Inhalt. Lag der Fokus in der Seite (Überschrift oder «Try again»), bekommt ihn
 * die neue Überschrift; sonst bleibt er, wo er ist (z. B. in der Kopfzeile oder beim ersten Laden).
 * @param {HTMLElement} root
 * @param {import('../html.js').SafeHtml} content
 */
function replaceKeepingFocus(root, content) {
  const hadFocus = root.contains(document.activeElement);
  renderHtml(root, content);
  const heading = root.querySelector('h1');
  if (hadFocus && heading instanceof HTMLElement) heading.focus();
}

/**
 * @param {string} label z. B. M123
 * @param {string | null} titleText
 */
const headingText = (label, titleText) => (titleText ? html`${label} - <span lang="de">${titleText}</span>` : html`${label}`);

/**
 * @param {string | null} url
 * @param {string} text
 */
const officialLink = (url, text) => (url
  ? html`<a class="text-link" href="${url}" target="_blank" rel="noopener noreferrer">${text}${OPENS_NEW_TAB}</a>`
  : '');

/**
 * @param {HTMLElement} root
 * @param {Record<string, string>} params
 */
export function show(root, params) {
  const number = params.id;
  const label = moduleLabel(number);
  const controller = new AbortController();
  document.title = `${label} · StudyMate`;

  const showLoading = () => replaceKeepingFocus(root, html`
    <div class="page module-page">
      ${BACK_LINK}
      <h1 class="display-title module-title" tabindex="-1">Looking up ${label}</h1>
      <p class="lead" role="status">Looking up the official module description…</p>
    </div>
  `);

  const load = async () => {
    try {
      const res = await fetch(`/api/modules/${number}`, { cache: 'no-store', signal: controller.signal });
      if (!res.ok) throw new Error(`Status ${res.status}`);
      const data = /** @type {ModuleLookup} */ (await res.json());
      if (data.state === 'ready' && data.module) showDashboard(root, data, label, controller.signal);
      else showUnavailable(root, data, label);
    } catch (error) {
      if (controller.signal.aborted) return;
      console.error(error);
      replaceKeepingFocus(root, html`
        <div class="page module-page">
          ${BACK_LINK}
          <h1 class="display-title module-title" tabindex="-1">${label}</h1>
          <p class="search-message search-error" role="alert">StudyMate can't be reached. Check your connection and try again.</p>
          <div class="module-actions">
            <button class="btn btn-secondary" type="button" data-action="retry">Try again</button>
          </div>
        </div>
      `);
      root.querySelector('[data-action="retry"]')?.addEventListener('click', () => {
        showLoading();
        void load();
      });
    }
  };
  showLoading();
  void load();
  return () => controller.abort();
}

/**
 * Modul ohne vorbereitete Beschreibung, ausserhalb des Pilots oder unbekannt.
 * @param {HTMLElement} root
 * @param {ModuleLookup} data
 * @param {string} label
 */
function showUnavailable(root, data, label) {
  const message = {
    not_prepared: html`${label} is part of the GBC pilot, but its official description hasn't been prepared in StudyMate yet.`,
    not_in_pilot: html`${label} isn't part of the GBC pilot yet.`,
    unknown: html`${label} isn't on StudyMate's module list. Check the number and try again.`,
    ready: html``,
  }[data.state];
  replaceKeepingFocus(root, html`
    <div class="page module-page">
      ${BACK_LINK}
      <h1 class="display-title module-title" tabindex="-1">${headingText(label, data.catalogTitle)}</h1>
      <p class="lead">${message}</p>
      <div class="module-actions">
        <a class="btn btn-primary" href="/">Look up another module</a>
        ${officialLink(data.officialUrl, 'View the official description on modulbaukasten.ch')}
      </div>
    </div>
  `);
}

/**
 * @param {HTMLElement} root
 * @param {ModuleLookup} data
 * @param {string} label
 * @param {AbortSignal} signal
 */
function showDashboard(root, data, label, signal) {
  const module = /** @type {NonNullable<ModuleLookup['module']>} */ (data.module);
  const count = module.objectives.length;
  const range = examDateRange();
  replaceKeepingFocus(root, html`
    <div class="page module-page">
      ${BACK_LINK}
      <h1 class="display-title module-title" tabindex="-1">${headingText(label, module.title)}</h1>
      <p class="module-meta">${count} learning ${count === 1 ? 'objective' : 'objectives'} · Version ${module.versionLabel}</p>

      <section class="panel" aria-labelledby="objectives-title">
        <h2 class="panel-title" id="objectives-title">Learning objectives</h2>
        <ol class="objective-list" lang="de">
          ${module.objectives.map((objective) => html`
            <li class="objective"><span class="objective-number" aria-hidden="true">${objective.number}</span><span>${objective.text}</span></li>`)}
        </ol>
      </section>

      <section class="panel" aria-labelledby="test-title">
        <h2 class="panel-title" id="test-title">Next test</h2>
        ${data.canSave ? html`
          <form class="exam-form" novalidate>
            <label class="field-label" for="exam-date">Date of your next test in ${label}</label>
            <div class="exam-row">
              <input class="input exam-input" id="exam-date" name="examDate" type="date"
                min="${range.min}" max="${range.max}" value="${data.examDate ?? ''}">
              <button class="btn btn-secondary" type="submit">Save date</button>
            </div>
            <p class="field-error" id="exam-date-error" role="alert"></p>
            <p class="exam-status" role="status">${data.examDate ? `Saved: test on ${formatDate(data.examDate)}.` : ''}</p>
          </form>` : html`
          <p>Sign in or continue as a guest to save the date of your next test.</p>
          <a class="text-link" href="/login">Sign in</a>`}
      </section>

      <p class="source-note">
        Official module description from the Modulbaukasten of ICT-Berufsbildung Schweiz, version ${module.versionLabel}${module.published ? html`, dated ${module.published}` : ''}.
        StudyMate is an unofficial learning aid.
      </p>
      ${data.officialUrl ? html`<p class="source-link">${officialLink(data.officialUrl, 'View the official description')}</p>` : ''}
    </div>
  `);

  if (!data.canSave) return;
  // Für «My modules» merken (nur mit Session; Fehler hier stören die Seite nicht)
  void fetch(`/api/my-modules/${data.number}`, {
    method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: '{}', signal,
  }).catch(() => {});

  const form = /** @type {HTMLFormElement} */ (root.querySelector('.exam-form'));
  const input = /** @type {HTMLInputElement} */ (root.querySelector('#exam-date'));
  const error = /** @type {HTMLElement} */ (root.querySelector('#exam-date-error'));
  const status = /** @type {HTMLElement} */ (root.querySelector('.exam-status'));
  const rangeMessage = `Choose a date between ${formatDate(range.min)} and ${formatDate(range.max)}.`;
  let saved = data.examDate;
  let busy = false;

  const clearError = () => {
    error.textContent = '';
    input.removeAttribute('aria-invalid');
    input.removeAttribute('aria-describedby');
  };
  /** @param {string} message */
  const showError = (message) => {
    error.textContent = message;
    input.setAttribute('aria-invalid', 'true');
    input.setAttribute('aria-describedby', 'exam-date-error');
    input.focus();
  };

  input.addEventListener('input', () => {
    clearError();
    // Die Meldung «Saved: …» passt nicht mehr zu einem geänderten Feld
    if ((input.value || null) !== saved) status.textContent = '';
  });

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (busy) return;
    clearError();
    // Halb ausgefülltes Feld: value ist leer, darf aber kein gespeichertes Datum löschen
    if (input.validity.badInput) return showError('Enter a complete date with day, month and year.');
    const examDate = input.value || null;
    if (examDate === null && saved === null) return showError('Choose the date of your next test first.');
    if (examDate !== null && !isValidExamDate(examDate)) return showError(rangeMessage);
    busy = true;
    try {
      const res = await fetch(`/api/my-modules/${data.number}/exam-date`, {
        method: 'PUT', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ examDate }), signal,
      });
      if (res.status === 400) return showError(rangeMessage);
      if (res.status === 401) return showError('Your session has ended. Reload the page to sign in or continue as a guest.');
      if (!res.ok) throw new Error(`Status ${res.status}`);
      status.textContent = examDate ? `Saved: test on ${formatDate(examDate)}.` : 'Test date removed.';
      saved = examDate;
    } catch {
      if (!signal.aborted) showError("The date couldn't be saved. Check your connection and try again.");
    } finally {
      busy = false;
    }
  });
}
