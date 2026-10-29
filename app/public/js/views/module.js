// Modul-Dashboard: offizielle Handlungsziele im Originalwortlaut (Deutsch), Prüfungsdatum und
// Quelle. Solange das Laden dauert, steht «Looking up M123» da; künstliche Wartezeiten gibt es
// nicht. Üben bietet die Seite nur an, wo es Fragen gibt (fürs ganze Modul und pro Handlungsziel).
// Was StudyMate noch nicht kann (Fortschritt, Arbeitsblätter), zeigt sie nicht an.
// Rahmen mit Zurück-Link, Überschrift und Live-Regionen bleibt stehen (Ansagen funktionieren,
// der Fokus auf der Überschrift bleibt); nur der Teil darunter wechselt mit dem Zustand.
import { examDateRange, isValidExamDate } from '../../../shared/exam-date.js';
import { moduleLabel, modulePath } from '../../../shared/modules.js';
import { html, renderHtml } from '../html.js';
import { showNotice } from '../notice.js';
import { continueAsGuest, describeSession, guestErrorText } from '../session.js';

export const title = 'Module';

const OPENS_NEW_TAB = html`<span class="visually-hidden"> (opens in a new tab)</span>`;
const LOADING_TEXT = 'Looking up the official module description…';

/**
 * @typedef {object} ModuleLookup
 * @property {string} number
 * @property {'ready' | 'not_prepared' | 'not_in_pilot' | 'unknown' | 'no_catalog'} state
 * @property {string | null} officialUrl
 * @property {string | null} catalogTitle
 * @property {{ title: string, versionLabel: string, published: string | null, objectives: Array<{ number: number, text: string }> } | null} module
 * @property {{ total: number, byObjective: Record<string, number> } | null} practice aktive Fragen, insgesamt und pro Handlungsziel
 * @property {boolean} canSave
 * @property {boolean} isGuest
 * @property {string | null} examDate
 */

/**
 * @typedef {object} PageState
 * @property {import('../html.js').SafeHtml} heading
 * @property {string} [status] Ansage (role=status), z. B. während des Ladens
 * @property {string} [alert] Fehler (role=alert)
 * @property {import('../html.js').SafeHtml} [body]
 */

/**
 * @param {string} isoDate JJJJ-MM-TT
 */
export function formatDate(isoDate) {
  return new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' })
    .format(new Date(`${isoDate}T00:00:00Z`));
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
 * @param {{ refresh?: boolean }} [options] refresh: alter Inhalt bleibt bis zur Antwort stehen
 */
export function show(root, params, { refresh = false } = {}) {
  const number = params.id;
  const label = moduleLabel(number);
  const controller = new AbortController();
  document.title = `${label} · StudyMate`;

  const drawFrame = () => {
    renderHtml(root, html`
      <div class="page module-page">
        <a class="back-link" href="/">Start page</a>
        <h1 class="display-title module-title" tabindex="-1">Looking up ${label}</h1>
        <p class="lead module-status" role="status">${LOADING_TEXT}</p>
        <p class="search-message search-error module-alert" role="alert"></p>
        <div class="module-body"></div>
      </div>
    `);
    return {
      heading: /** @type {HTMLElement} */ (root.querySelector('h1')),
      status: /** @type {HTMLElement} */ (root.querySelector('.module-status')),
      alert: /** @type {HTMLElement} */ (root.querySelector('.module-alert')),
      body: /** @type {HTMLElement} */ (root.querySelector('.module-body')),
    };
  };
  // Beim Neuzeichnen für einen anderen Tab steht der alte Inhalt, bis die Antwort da ist
  let frame = refresh ? null : drawFrame();

  /**
   * Neuer Zustand. Die Überschrift wird ein neues Element: Hatte die alte den Fokus (oder lag er
   * im alten Inhalt, z. B. auf «Try again»), bekommt ihn die neue, und Screenreader sagen sie an.
   * @param {PageState} state
   */
  const setState = (state) => {
    let hadFocus;
    /** @type {number | null} */
    let keepScroll = null;
    if (!frame) {
      hadFocus = root.contains(document.activeElement);
      keepScroll = window.scrollY;
      frame = drawFrame();
    } else {
      hadFocus = frame.body.contains(document.activeElement) || document.activeElement === frame.heading;
    }
    const heading = /** @type {HTMLElement} */ (frame.heading.cloneNode(false));
    renderHtml(heading, state.heading);
    frame.heading.replaceWith(heading);
    frame.heading = heading;
    frame.status.textContent = state.status ?? '';
    frame.alert.textContent = state.alert ?? '';
    renderHtml(frame.body, state.body ?? html``);
    if (hadFocus) heading.focus({ preventScroll: keepScroll !== null });
    if (keepScroll !== null) window.scrollTo({ top: keepScroll, left: 0, behavior: 'instant' });
  };

  /** @param {{ focusDate?: boolean }} [options] */
  const load = async (options = {}) => {
    if (frame) setState({ heading: html`Looking up ${label}`, status: LOADING_TEXT });
    try {
      const res = await fetch(`/api/modules/${number}`, { cache: 'no-store', signal: controller.signal });
      if (!res.ok) throw new Error(`Status ${res.status}`);
      const data = /** @type {ModuleLookup} */ (await res.json());
      if (data.state === 'ready' && data.module) {
        showDashboard({ root, setState, data, label, signal: controller.signal, focusDate: options.focusDate ?? false, reload: load });
      } else {
        showUnavailable(setState, data, label);
      }
    } catch (error) {
      if (controller.signal.aborted) return;
      console.error(error);
      // Es lädt nichts mehr, also steht auch nicht mehr «Looking up» da
      setState({
        heading: html`${label}`,
        alert: "StudyMate can't be reached. Check your connection and try again.",
        body: html`<div class="module-actions"><button class="btn btn-secondary" type="button" data-action="retry">Try again</button></div>`,
      });
      root.querySelector('[data-action="retry"]')?.addEventListener('click', () => void load());
    }
  };
  void load();
  return () => controller.abort();
}

/**
 * Modul ohne vorbereitete Beschreibung, ausserhalb des Pilots, unbekannt oder ohne Katalog.
 * @param {(state: PageState) => void} setState
 * @param {ModuleLookup} data
 * @param {string} label
 */
function showUnavailable(setState, data, label) {
  const message = {
    not_prepared: html`${label} is part of the GBC pilot, but its official description hasn't been prepared in StudyMate yet.`,
    not_in_pilot: html`${label} isn't part of the GBC pilot yet.`,
    unknown: html`${label} isn't on StudyMate's module list. Check the number and try again.`,
    no_catalog: html`StudyMate's module list isn't available right now, so ${label} can't be looked up. Try again later.`,
    ready: html``,
  }[data.state];
  setState({
    heading: headingText(label, data.catalogTitle),
    body: html`
      <p class="lead">${message}</p>
      <div class="module-actions">
        <a class="btn btn-primary" href="/">Look up another module</a>
        ${officialLink(data.officialUrl, 'View the official description on modulbaukasten.ch')}
      </div>
    `,
  });
}

/**
 * @param {object} options
 * @param {HTMLElement} options.root Seite (Teile werden nach dem Zeichnen darin gesucht)
 * @param {(state: PageState) => void} options.setState
 * @param {ModuleLookup} options.data
 * @param {string} options.label
 * @param {AbortSignal} options.signal
 * @param {boolean} options.focusDate Fokus ins Datumsfeld (nach «Continue as a guest»)
 * @param {(options?: { focusDate?: boolean }) => Promise<void>} options.reload
 */
function showDashboard({ root, setState, data, label, signal, focusDate, reload }) {
  const module = /** @type {NonNullable<ModuleLookup['module']>} */ (data.module);
  const count = module.objectives.length;
  const practicePath = modulePath(data.number, 'practice');
  const questions = data.practice?.byObjective ?? {};
  const range = examDateRange();
  // Vom Server zusammen mit dem Modul: stimmt auch, wenn der Anmeldestatus im Browser noch lädt
  const isGuest = data.isGuest;
  setState({
    heading: headingText(label, module.title),
    body: html`
      <p class="module-meta">${count} learning ${count === 1 ? 'objective' : 'objectives'} · Version ${module.versionLabel}</p>
      ${data.practice?.total ? html`
        <div class="module-actions">
          <a class="btn btn-primary btn-lg" href="${practicePath}">Start practice</a>
        </div>` : html`
        <p class="module-note">There are no practice questions for ${label} yet.</p>`}

      <section class="panel" aria-labelledby="objectives-title">
        <h2 class="panel-title" id="objectives-title">Learning objectives</h2>
        <ol class="objective-list" lang="de">
          ${module.objectives.map((objective) => html`
            <li class="objective"><span class="objective-number" aria-hidden="true">${objective.number}</span><div class="objective-body">
              <span>${objective.text}</span>
              ${questions[String(objective.number)] ? html`<a class="text-link objective-practice" lang="en" href="${`${practicePath}?objective=${objective.number}`}">Practise<span class="visually-hidden"> objective ${objective.number}</span></a>` : ''}
            </div></li>`)}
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
          </form>
          ${isGuest ? html`
            <p class="guest-hint">As a guest, your modules and test dates stay in this browser as long as you open
              StudyMate at least once a week. Sign in to keep them.</p>` : ''}` : html`
          <p>Sign in or continue as a guest to save the date of your next test.</p>
          <div class="module-actions">
            <a class="text-link" href="/login">Sign in</a>
            <button class="btn btn-secondary" type="button" data-action="guest">Continue as a guest</button>
          </div>
          <p class="field-error" id="guest-error" role="alert"></p>`}
      </section>

      <p class="source-note">
        Official module description from the Modulbaukasten of ICT-Berufsbildung Schweiz, version ${module.versionLabel}${module.published ? html`, dated ${module.published}` : ''}.
        StudyMate is an unofficial learning aid.
      </p>
      ${data.officialUrl ? html`<p class="source-link">${officialLink(data.officialUrl, 'View the official description')}</p>` : ''}
    `,
  });

  if (!data.canSave) {
    // Gast direkt hier: danach erscheint das Datumsfeld, und der Fokus steht darin
    const guestButton = /** @type {HTMLButtonElement} */ (root.querySelector('[data-action="guest"]'));
    const guestError = /** @type {HTMLElement} */ (root.querySelector('#guest-error'));
    guestButton.addEventListener('click', async () => {
      if (guestButton.getAttribute('aria-disabled') === 'true') return;
      // aria-disabled statt disabled: Der Fokus bleibt auf dem Knopf
      guestButton.setAttribute('aria-disabled', 'true');
      guestButton.textContent = 'Continuing as a guest…';
      guestError.textContent = '';
      try {
        const session = await continueAsGuest();
        if (signal.aborted) return;
        showNotice(describeSession(session));
        await reload({ focusDate: true });
      } catch (error) {
        if (signal.aborted) return;
        guestButton.removeAttribute('aria-disabled');
        guestButton.textContent = 'Continue as a guest';
        guestError.textContent = guestErrorText(error);
      }
    });
    return;
  }

  // Für «My modules» merken (nur mit Session; Fehler hier stören die Seite nicht)
  void fetch(`/api/my-modules/${data.number}`, {
    method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: '{}', signal,
  }).catch(() => {});

  const form = /** @type {HTMLFormElement} */ (root.querySelector('.exam-form'));
  const input = /** @type {HTMLInputElement} */ (root.querySelector('#exam-date'));
  const error = /** @type {HTMLElement} */ (root.querySelector('#exam-date-error'));
  const status = /** @type {HTMLElement} */ (root.querySelector('.exam-status'));
  if (focusDate) input.focus();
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
  // Bereich erst beim Absenden: Die Seite kann über Mitternacht offen bleiben
  const rangeMessage = () => {
    const { min, max } = examDateRange();
    return `Choose a date between ${formatDate(min)} and ${formatDate(max)}.`;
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
    if (input.validity.badInput) {
      return showError(saved
        ? 'Enter a complete date with day, month and year, or clear all parts to remove the date.'
        : 'Enter a complete date with day, month and year.');
    }
    const examDate = input.value || null;
    if (examDate === null && saved === null) return showError('Choose the date of your next test first.');
    if (examDate !== null && !isValidExamDate(examDate)) return showError(rangeMessage());
    busy = true;
    try {
      const res = await fetch(`/api/my-modules/${data.number}/exam-date`, {
        method: 'PUT', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ examDate }), signal,
      });
      if (res.status === 400) return showError(rangeMessage());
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
