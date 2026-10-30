// Modul-Dashboard: offizielle Handlungsziele im Originalwortlaut (Deutsch), Fortschritt (mit Konto
// oder als Gast), Prüfungsdatum und Quelle. Solange das Laden dauert, steht «Looking up M123» da;
// künstliche Wartezeiten gibt es nicht. Üben bietet die Seite nur an, wo es Fragen gibt (fürs ganze
// Modul und pro Handlungsziel). «Scan a worksheet» führt zu den Arbeitsblättern (nur mit Konto).
// Rahmen mit Zurück-Link, Überschrift und Live-Regionen bleibt stehen (Ansagen funktionieren,
// der Fokus auf der Überschrift bleibt); nur der Teil darunter wechselt mit dem Zustand.
import { examDateRange, isValidExamDate } from '../../../shared/exam-date.js';
import { READINESS_ANSWERS } from '../../../shared/progress.js';
import { moduleLabel, modulePath } from '../../../shared/modules.js';
import { html, renderHtml } from '../html.js';
import { showNotice } from '../notice.js';
import { bar, formatDay, inDays, objectiveStanding, plural, testDateLink } from '../progress-parts.js';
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
 * @property {import('../progress-parts.js').Progress | null} progress nur mit Konto oder als Gast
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
        // «Set your test date» von der Fortschrittsseite führt mit #exam-date hierher. Die Sprungmarke
        // gilt nur einmal: Sonst zöge jedes Neuzeichnen (anderer Tab, «Try again») den Fokus ins Feld
        const fromLink = location.hash === '#exam-date';
        if (fromLink) history.replaceState(history.state, '', location.pathname + location.search);
        const focusDate = options.focusDate ?? fromLink;
        showDashboard({ root, setState, data, label, signal: controller.signal, focusDate, reload: load });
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
 * Warum es zu einem Modul nichts gibt (auch für die Fortschrittsseite).
 * @param {ModuleLookup['state']} state
 * @param {string} label
 */
export function unavailableMessage(state, label) {
  return {
    not_prepared: html`${label} is part of the GBC pilot, but its official description hasn't been prepared in StudyMate yet.`,
    not_in_pilot: html`${label} isn't part of the GBC pilot yet.`,
    unknown: html`${label} isn't on StudyMate's module list. Check the number and try again.`,
    no_catalog: html`StudyMate's module list isn't available right now, so ${label} can't be looked up. Try again later.`,
    ready: html``,
  }[state];
}

/**
 * Modul ohne vorbereitete Beschreibung, ausserhalb des Pilots, unbekannt oder ohne Katalog.
 * @param {(state: PageState) => void} setState
 * @param {ModuleLookup} data
 * @param {string} label
 */
function showUnavailable(setState, data, label) {
  const message = unavailableMessage(data.state, label);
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
 * Kennzahlen oben auf dem Dashboard; dieselben Zahlen wie auf der Fortschrittsseite.
 * @param {import('../progress-parts.js').Progress} progress
 * @param {number} objectiveCount
 * @param {string} progressPath Fortschrittsseite (dort steht die Formel)
 */
function statsContent(progress, objectiveCount, progressPath) {
  const readiness = progress.readiness;
  const dateLink = testDateLink(progress, '#exam-date');
  return html`
    <h2 class="visually-hidden" id="stats-title">Your progress</h2>
    <ul class="stat-list">
      <li class="stat"><span class="stat-value">${progress.overall}%</span><span class="stat-label">Overall progress</span></li>
      <li class="stat"><span class="stat-value">${progress.answered}</span><span class="stat-label">Questions answered</span></li>
      <li class="stat"><span class="stat-value">${progress.topicsMastered} of ${objectiveCount}</span><span class="stat-label">Topics mastered</span></li>
      <li class="stat stat-test">
        <span class="stat-label">Next test</span>
        ${dateLink ?? (progress.test ? html`
          <span class="stat-value">${inDays(progress.test.daysLeft)}</span>
          <span class="stat-note">${formatDay(progress.test.date)}</span>
          ${readiness.state === 'ready' ? html`
            <span class="stat-note">Test readiness ${readiness.percent}%</span>
            ${bar(readiness.percent ?? 0)}
            <span class="stat-note">Based on your last ${READINESS_ANSWERS} answers.</span>
            <a class="text-link" href="${progressPath}">How it's calculated</a>` : html`
            <span class="stat-note">Test readiness after ${plural(READINESS_ANSWERS, 'answer', 'answers')} (${readiness.answered} so far)</span>`}` : '')}
      </li>
    </ul>`;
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
  const progress = data.progress;
  const standings = new Map((progress?.objectives ?? []).map((item) => [item.number, item]));
  const questions = data.practice?.byObjective ?? {};
  const range = examDateRange();
  // Vom Server zusammen mit dem Modul: stimmt auch, wenn der Anmeldestatus im Browser noch lädt
  const isGuest = data.isGuest;
  setState({
    heading: headingText(label, module.title),
    body: html`
      <p class="module-meta">${count} learning ${count === 1 ? 'objective' : 'objectives'} · Version ${module.versionLabel}</p>
      <div class="module-actions">
        ${data.practice?.total ? html`<a class="btn btn-primary btn-lg" href="${practicePath}">Start practice</a>` : ''}
        ${progress ? html`<a class="btn btn-secondary btn-lg" href="${modulePath(data.number, 'progress')}">See progress</a>` : ''}
        <a class="btn btn-secondary btn-lg" href="${modulePath(data.number, 'files')}">Scan a worksheet</a>
      </div>
      ${data.practice?.total ? '' : html`<p class="module-note">There are no practice questions for ${label} yet.</p>`}
      ${progress ? html`<section class="module-stats" aria-labelledby="stats-title">${statsContent(progress, count, modulePath(data.number, 'progress'))}</section>` : ''}

      <section class="panel" aria-labelledby="objectives-title">
        <h2 class="panel-title" id="objectives-title">Learning objectives</h2>
        <ol class="objective-list" lang="de">
          ${module.objectives.map((objective) => html`
            <li class="objective"><span class="objective-number" aria-hidden="true">${objective.number}</span><div class="objective-body">
              <span>${objective.text}</span>
              ${standings.has(objective.number) ? objectiveStanding(/** @type {import('../progress-parts.js').ObjectiveProgress} */ (standings.get(objective.number))) : ''}
              ${questions[String(objective.number)] ? html`<a class="text-link objective-practice" lang="en" href="${`${practicePath}?objective=${objective.number}`}">Practise<span class="visually-hidden"> objective ${objective.number}</span></a>` : ''}
            </div></li>`)}
        </ol>
        ${progress?.objectives.some((item) => item.status === 'no_questions') ? html`
          <p class="module-note">Learning objectives without questions count as 0% in your overall progress.</p>` : ''}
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
              <button class="btn btn-ghost" type="button" data-action="remove-date" ${data.examDate ? '' : html`hidden`}>Remove date</button>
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
  const removeButton = /** @type {HTMLButtonElement} */ (root.querySelector('[data-action="remove-date"]'));
  const stats = root.querySelector('.module-stats');
  if (focusDate) input.focus();

  // «Set your test date» in den Kennzahlen: Fokus ins Datumsfeld (der Router überlässt die
  // Sprungmarke dem Browser, und der setzt den Fokus nicht überall)
  stats?.addEventListener('click', (event) => {
    if (!(event.target instanceof Element) || !event.target.closest('[data-action="set-date"]')) return;
    event.preventDefault();
    input.focus();
  });

  /** Kennzahlen nach einem neuen Datum neu holen (Tage bis zum Test, Test readiness). Nur die
   * Antwort auf die letzte Anfrage zählt: Zwei schnelle Speicherungen dürfen sich nicht überholen. */
  let statsRequest = 0;
  const refreshStats = async () => {
    if (!stats) return;
    const request = ++statsRequest;
    try {
      const res = await fetch(`/api/modules/${data.number}`, { cache: 'no-store', signal });
      if (!res.ok) return;
      const fresh = /** @type {ModuleLookup} */ (await res.json());
      if (fresh.progress && !signal.aborted && request === statsRequest) renderHtml(stats, statsContent(fresh.progress, count, modulePath(data.number, 'progress')));
    } catch {
      // Die Kennzahlen bleiben dann beim alten Stand; das Datum selbst ist gespeichert
    }
  };

  removeButton.addEventListener('click', () => {
    // Während eine Speicherung läuft, ginge das Entfernen verloren: dann nichts tun
    if (busy) return;
    // Fokus vorher ins Feld: Der Knopf verschwindet nach dem Entfernen
    input.value = '';
    input.focus();
    form.requestSubmit();
  });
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
      removeButton.hidden = saved === null;
      void refreshStats();
    } catch {
      if (!signal.aborted) showError("The date couldn't be saved. Check your connection and try again.");
    } finally {
      busy = false;
    }
  });
}
