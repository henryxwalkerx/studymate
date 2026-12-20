// Modul-Dashboard: Handlungsziele (übersetzt, wo es eine englische Fassung gibt), Fortschritt (mit Konto
// oder als Gast), Prüfungsdatum und Quelle. Solange das Laden dauert, steht «Looking up M123» da;
// künstliche Wartezeiten gibt es nicht. Üben bietet die Seite nur an, wo es Fragen gibt (fürs ganze
// Modul und pro Handlungsziel). «Scan a worksheet» führt zu den Arbeitsblättern (nur mit Konto).
// Rahmen mit Zurück-Link, Überschrift und Live-Regionen bleibt stehen (Ansagen funktionieren,
// der Fokus auf der Überschrift bleibt); nur der Teil darunter wechselt mit dem Zustand.
import { examDateRange, isValidExamDate } from '../../../shared/exam-date.js';
import { READINESS_ANSWERS } from '../../../shared/progress.js';
import { moduleLabel, modulePath } from '../../../shared/modules.js';
import { mountFlashcards } from '../flashcards.js';
import { html, renderHtml } from '../html.js';
import { showNotice } from '../notice.js';
import { bar, formatDay, inDays, objectiveStanding, plural, streakPanel, testDateLink } from '../progress-parts.js';
import { continueAsGuest, describeSession, guestErrorText } from '../session.js';
import { MODES } from '../study-top.js';

export const title = 'Module';

const OPENS_NEW_TAB = html`<span class="visually-hidden"> (opens in a new tab)</span>`;
const LOADING_TEXT = 'Looking up the official module description…';

/**
 * @typedef {object} ModuleLookup
 * @property {string} number
 * @property {'ready' | 'not_prepared' | 'not_in_pilot' | 'unknown' | 'no_catalog'} state
 * @property {string | null} officialUrl
 * @property {string | null} catalogTitle
 * @property {{ title: string, language: string, versionLabel: string, published: string | null, objectives: Array<{ number: number, text: string }> } | null} module
 * @property {{ total: number, byObjective: Record<string, number> } | null} practice aktive Fragen, insgesamt und pro Handlungsziel
 * @property {{ written: number, terms: number } | null} study feste Inhalte: schriftliche Aufgaben und Begriffe
 * @property {boolean} canSave
 * @property {boolean} isGuest
 * @property {string | null} examDate
 * @property {import('../progress-parts.js').Progress | null} progress nur mit Konto oder als Gast
 * @property {Exercises | null} exercises KI-Aufgaben (Lookup-Schritt 3)
 */

/**
 * Wie exerciseStatus in server/ai/exercises.js
 * @typedef {object} Exercises
 * @property {'not_set_up' | 'off' | 'needs_consent' | 'none' | 'queued' | 'running' | 'waiting' | 'done' | 'failed'} state
 * @property {number} objectivesDone
 * @property {number} objectivesTotal
 * @property {number} written
 * @property {string | null} error
 * @property {string | null} retryAt
 */

/** Gründe, aus denen das Schreiben scheitert oder wartet (Fehlercodes des Servers) */
const EXERCISE_ERRORS = {
  refusal: 'The AI declined to write exercises for some learning objectives.',
  max_tokens: 'Some exercises came out incomplete and were left out.',
  invalid_output: 'Some exercises came out incomplete and were left out.',
  rejected: 'The AI service rejected the request.',
  rate_limited: 'The AI service is busy right now.',
  unavailable: "The AI service can't be reached right now.",
};

/**
 * Bereich «Practice exercises»: ehrlicher Zustand mit echten Zahlen.
 * @param {Exercises} exercises
 * @param {{ label: string, isAccount: boolean, practicePath: string }} context
 */
function exercisesContent(exercises, { label, isAccount, practicePath }) {
  const { state, written, objectivesDone, objectivesTotal } = exercises;
  const count = `${written} practice ${written === 1 ? 'exercise' : 'exercises'}`;
  const sofar = written > 0 && state !== 'done'
    ? html`<p class="exercise-sofar">${count} for ${objectivesDone} of ${objectivesTotal} learning objectives are written.</p>
      <a class="text-link" href="${practicePath}">Practise them</a>`
    : '';
  const aiNote = written > 0 ? html`<p class="module-note">Written by AI. No person has checked these questions yet. If something looks wrong, report it while you practise.</p>` : '';
  switch (state) {
    case 'done':
      return html`<p class="exercise-state"><strong>Wrote ${count}</strong> for all ${objectivesTotal} learning objectives.</p>${aiNote}`;
    case 'not_set_up':
      return html`${sofar}<p class="exercise-state">Exercise writing isn't set up on this server.</p>`;
    case 'off':
      return html`${sofar}<p class="exercise-state">Exercise writing is switched off on this server right now.</p>`;
    case 'needs_consent':
      return html`${sofar}<p class="exercise-state">Exercise writing for official modules needs the written consent of ICT-Berufsbildung Schweiz. StudyMate doesn't have it yet.</p>`;
    case 'queued':
    case 'running':
      return html`
        <p class="exercise-state">Writing practice exercises for ${label}… ${objectivesDone} of ${objectivesTotal} learning objectives done.</p>
        <progress class="practice-progress" max="${objectivesTotal}" value="${objectivesDone}" aria-hidden="true"></progress>
        ${sofar}${aiNote}`;
    case 'waiting':
      return html`
        <p class="exercise-state">${exercises.error === 'budget' || exercises.error === 'user_budget'
          ? (exercises.error === 'budget'
            ? "Today's budget for the AI is used up. Writing continues tomorrow."
            : "The share of today's AI budget for the person who started this is used up. Writing continues tomorrow.")
          : `${EXERCISE_ERRORS[/** @type {keyof typeof EXERCISE_ERRORS} */ (exercises.error)] ?? 'Writing paused.'} StudyMate tries again in a moment.`}</p>
        ${sofar}${aiNote}`;
    case 'failed':
      return html`
        <p class="exercise-state">${EXERCISE_ERRORS[/** @type {keyof typeof EXERCISE_ERRORS} */ (exercises.error)] ?? 'Writing the exercises went wrong.'}
          ${objectivesDone} of ${objectivesTotal} learning objectives have exercises.</p>
        ${isAccount ? html`<div class="module-actions"><button class="btn btn-secondary" type="button" data-action="exercises-retry">Try again</button></div>` : ''}
        ${written > 0 ? html`<p class="exercise-sofar"><a class="text-link" href="${practicePath}">Practise the ${count} written so far</a></p>` : ''}${aiNote}`;
    default:
      return isAccount
        ? html`<p class="exercise-state">Starting to write practice exercises for ${label}…</p>`
        : html`<p class="exercise-state">No exercises have been written for ${label} yet. Sign in to have StudyMate write them.</p>`;
  }
}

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
const headingText = (label, titleText, language = 'de') => (titleText ? html`${label} - <span lang="${language}">${titleText}</span>` : html`${label}`);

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
        <!-- Kurze Ansagen der KI-Aufgaben; bleibt beim leisen Neuladen stehen -->
        <p class="visually-hidden module-live" role="status"></p>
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

  /** Leises Neuladen (KI-Aufgaben fertig): Fokus, Scrollposition und ein getipptes Datum bleiben */
  let quiet = false;

  /**
   * Neuer Zustand. Die Überschrift wird ein neues Element: Hatte die alte den Fokus (oder lag er
   * im alten Inhalt, z. B. auf «Try again»), bekommt ihn die neue, und Screenreader sagen sie an.
   * Beim leisen Neuladen bleiben Überschrift, Fokus und Scrollposition.
   * @param {PageState} state
   */
  const setState = (state) => {
    let hadFocus;
    /** @type {number | null} */
    let keepScroll = null;
    if (quiet && frame) {
      const active = document.activeElement;
      const selector = active instanceof HTMLElement && frame.body.contains(active)
        ? (active.id ? `#${CSS.escape(active.id)}` : active.dataset.action ? `[data-action="${CSS.escape(active.dataset.action)}"]` : null)
        : null;
      const scroll = window.scrollY;
      renderHtml(frame.body, state.body ?? html``);
      const target = selector ? frame.body.querySelector(selector) : null;
      if (target instanceof HTMLElement) target.focus({ preventScroll: true });
      else if (selector) frame.heading.focus({ preventScroll: true });
      window.scrollTo({ top: scroll, left: 0, behavior: 'instant' });
      return;
    }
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

  /** @param {{ focusDate?: boolean, quiet?: boolean }} [options] */
  const load = async (options = {}) => {
    if (frame && !options.quiet) setState({ heading: html`Looking up ${label}`, status: LOADING_TEXT });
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
        const typed = /** @type {HTMLInputElement | null} */ (root.querySelector('#exam-date'));
        const typedDate = options.quiet && typed ? typed.value : null;
        quiet = Boolean(options.quiet);
        try {
          showDashboard({ root, setState, data, label, signal: controller.signal, focusDate, reload: load });
        } finally {
          quiet = false;
        }
        // Ein getipptes, noch nicht gespeichertes Datum geht beim leisen Neuladen nicht verloren
        const input = /** @type {HTMLInputElement | null} */ (root.querySelector('#exam-date'));
        if (input && typedDate !== null && typedDate !== input.value) {
          input.value = typedDate;
          input.dispatchEvent(new Event('input'));
        }
      } else {
        showUnavailable(setState, data, label);
      }
    } catch (error) {
      if (controller.signal.aborted) return;
      console.error(error);
      // Leises Neuladen gescheitert: Die Seite bleibt, wie sie ist
      if (options.quiet) return;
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
 * KI-Aufgaben: mit Konto starten, solange keine da sind (Lookup-Schritt 3), Fortschritt alle
 * 2 Sekunden nachführen, «Try again» bei Fehlern. Ist das Schreiben fertig, wird die Seite neu
 * geladen: Dann erscheinen «Start practice» und «Practise» pro Handlungsziel.
 * @param {object} options
 * @param {HTMLElement} options.root
 * @param {ModuleLookup} options.data
 * @param {string} options.label
 * @param {AbortSignal} options.signal
 * @param {(options?: { focusDate?: boolean, quiet?: boolean }) => Promise<void>} options.reload
 * @param {string} options.practicePath
 * @param {boolean} options.isAccount
 */
function watchExercises({ root, data, label, signal, reload, practicePath, isAccount }) {
  const body = root.querySelector('.exercises-body');
  const live = root.querySelector('.module-live');
  if (!(body instanceof HTMLElement) || !(live instanceof HTMLElement) || !data.exercises) return;
  const POLL_MS = 2_000;
  /** Warten (Budget, Ratenlimit): seltener nachfragen */
  const WAITING_POLL_MS = 30_000;
  let current = data.exercises;
  /** Nach dem leisen Neuladen übernimmt die neue Seite; diese Schleife hört auf */
  let stopped = false;

  /** Nur ein kurzer Satz wird angesagt, und nur, wenn sich etwas geändert hat */
  /** @param {Exercises} next */
  const announce = (next) => {
    if (next.state === 'done') live.textContent = `Wrote ${next.written} practice exercises for ${label}.`;
    else if (next.state === 'failed') live.textContent = 'Writing the exercises stopped before all learning objectives were done.';
    else if (next.state === 'running' && next.objectivesDone !== current.objectivesDone) {
      live.textContent = `${next.objectivesDone} of ${next.objectivesTotal} learning objectives done.`;
    } else if (next.state === 'waiting' && current.state !== 'waiting') live.textContent = 'Exercise writing is waiting.';
  };

  /** @param {Exercises} next */
  const show = (next) => {
    if (JSON.stringify(next) === JSON.stringify(current) && current.state !== 'none') return;
    const finished = ['running', 'queued', 'waiting'].includes(current.state) && (next.state === 'done' || next.state === 'failed');
    const firstWritten = current.written === 0 && next.written > 0 && !data.practice?.total;
    announce(next);
    current = next;
    if (finished || firstWritten) {
      // Leise neu laden, damit «Start practice» und die Links pro Ziel stimmen; Fokus, Scrollposition
      // und ein getipptes Datum bleiben
      stopped = true;
      void reload({ quiet: true });
      return;
    }
    const hadFocus = body.contains(document.activeElement);
    renderHtml(body, exercisesContent(next, { label, isAccount, practicePath }));
    if (hadFocus) /** @type {HTMLElement | null} */ (body.querySelector('button, a') ?? root.querySelector('#exercises-title'))?.focus();
  };

  const poll = async () => {
    while (!signal.aborted && !stopped && ['queued', 'running', 'waiting'].includes(current.state)) {
      await new Promise((resolve) => {
        setTimeout(resolve, current.state === 'waiting' ? WAITING_POLL_MS : POLL_MS);
      });
      // Im Hintergrund-Tab nicht nachfragen
      if (signal.aborted || stopped || document.hidden) continue;
      try {
        const res = await fetch(`/api/modules/${data.number}`, { cache: 'no-store', signal });
        if (!res.ok) continue;
        const fresh = /** @type {ModuleLookup} */ (await res.json());
        if (fresh.exercises && !signal.aborted && !stopped) show(fresh.exercises);
      } catch {
        // nächster Versuch beim nächsten Takt
      }
    }
  };

  /** @param {string} message @param {{ retry?: boolean }} [options] */
  const problem = (message, { retry = false } = {}) => {
    renderHtml(body, html`
      <p class="exercise-state">${message}</p>
      ${retry ? html`<div class="module-actions"><button class="btn btn-secondary" type="button" data-action="exercises-retry">Try again</button></div>` : ''}`);
    live.textContent = message;
  };

  const start = async () => {
    try {
      const res = await fetch(`/api/modules/${data.number}/exercises`, {
        method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: '{}', signal,
      });
      const result = /** @type {{ exercises?: Exercises, error?: string }} */ (await res.json().catch(() => ({})));
      if (signal.aborted) return;
      if (res.status === 429) {
        if (result.error === 'too_many_requests') return problem('There are too many requests right now. Wait a minute, then try again.', { retry: true });
        problem(result.error === 'target_limit'
          ? `Exercise writing for ${label} was already tried several times in the last 24 hours. Try again later.`
          : "You've started exercise writing 5 times in the last 24 hours. Try again later.");
        return;
      }
      if (res.status === 401) return problem('Your session has ended. Reload the page to sign in again.');
      if (res.status === 403) return problem('Writing exercises needs an account. Sign in first.');
      if (res.status === 404) return problem(`${label} isn't available in StudyMate right now.`);
      if (!res.ok || !result.exercises) return problem("Exercise writing couldn't be started.", { retry: true });
      show(result.exercises);
      void poll();
    } catch {
      if (!signal.aborted) problem("Exercise writing couldn't be started. Check your connection.", { retry: true });
    }
  };

  body.addEventListener('click', (event) => {
    if (event.target instanceof Element && event.target.closest('[data-action="exercises-retry"]')) {
      /** @type {HTMLElement | null} */ (root.querySelector('#exercises-title'))?.focus();
      renderHtml(body, html`<p class="exercise-state">Starting again…</p>`);
      void start();
    }
  });

  if (current.state === 'none' && isAccount) void start();
  else void poll();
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
 * Was es zum Modul gibt: Multiple Choice, schriftlicher Teil, Begriffe. Nur, was wirklich da ist.
 * @param {ModuleLookup} data
 */
function studyPanel(data) {
  const { written = 0, terms = 0 } = data.study ?? {};
  if (written + terms === 0) return '';
  const questions = data.practice?.total ?? 0;
  /** @param {import('../study-top.js').Mode} section @param {string} name @param {string} text */
  const entry = (section, name, text) => html`
    <li><a class="study-link" href="${modulePath(data.number, section)}">${MODES[section].icon}<span class="study-words"><span class="study-name">${name}</span> <span class="study-text">${text}</span></span></a></li>`;
  return html`
    <section class="study-material" aria-labelledby="study-title">
      <h2 class="visually-hidden" id="study-title">Study material</h2>
      <ul class="study-list">
        ${questions ? entry('practice', 'Multiple choice', `${plural(questions, 'question', 'questions')}, ten per round`) : ''}
        ${written ? entry('written', 'Written part', `${plural(written, 'question', 'questions')} with model answers`) : ''}
        ${terms ? entry('terms', 'Key terms', `${plural(terms, 'term', 'terms')} with abbreviations`) : ''}
      </ul>
      ${terms ? html`<div class="deck" role="group" aria-label="Flashcards"></div>` : ''}
    </section>`;
}

/**
 * Karteikarten unter den Kacheln. Ohne Antwort verschwindet nur der Platz dafür: Die Kachel
 * «Key terms» führt weiter zur Seite, und dort steht auch, was nicht ging.
 * @param {HTMLElement} root
 * @param {string} number
 * @param {AbortSignal} signal
 */
async function showFlashcards(root, number, signal) {
  const deck = root.querySelector('.deck');
  if (!(deck instanceof HTMLElement)) return;
  try {
    const res = await fetch(`/api/modules/${number}/study`, { cache: 'no-store', signal });
    if (!res.ok) throw new Error(`Status ${res.status}`);
    const { terms } = /** @type {import('../study-page.js').StudyContent} */ (await res.json());
    if (terms.length === 0) deck.remove();
    else mountFlashcards(deck, terms, { sort: false, signal });
  } catch {
    if (!signal.aborted) deck.remove();
  }
}

/**
 * @param {object} options
 * @param {HTMLElement} options.root Seite (Teile werden nach dem Zeichnen darin gesucht)
 * @param {(state: PageState) => void} options.setState
 * @param {ModuleLookup} options.data
 * @param {string} options.label
 * @param {AbortSignal} options.signal
 * @param {boolean} options.focusDate Fokus ins Datumsfeld (nach «Continue as a guest»)
 * @param {(options?: { focusDate?: boolean, quiet?: boolean }) => Promise<void>} options.reload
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
    heading: headingText(label, module.title, module.language),
    body: html`
      <p class="module-meta">${count} learning ${count === 1 ? 'objective' : 'objectives'} · Version ${module.versionLabel}</p>
      <div class="module-actions">
        ${data.practice?.total ? html`<a class="btn btn-primary btn-lg" href="${practicePath}">Start practice</a>` : ''}
        ${progress ? html`<a class="btn btn-secondary btn-lg" href="${modulePath(data.number, 'progress')}">See progress</a>` : ''}
        <a class="btn btn-secondary btn-lg" href="${modulePath(data.number, 'files')}">Scan a worksheet</a>
      </div>
      ${data.practice?.total ? '' : html`<p class="module-note">There are no practice questions for ${label} yet.</p>`}
      ${progress ? html`<div class="streak-slot">${streakPanel(progress)}</div>` : ''}

      ${studyPanel(data)}

      ${progress ? html`<section class="module-stats" aria-labelledby="stats-title">${statsContent(progress, count, modulePath(data.number, 'progress'))}</section>` : ''}

      ${data.exercises ? html`
        <section class="panel" aria-labelledby="exercises-title">
          <h2 class="panel-title" id="exercises-title" tabindex="-1">Practice exercises</h2>
          <div class="exercises-body">${exercisesContent(data.exercises, { label, isAccount: data.canSave && !isGuest, practicePath })}</div>
        </section>` : ''}

      <section class="panel" aria-labelledby="objectives-title">
        <h2 class="panel-title" id="objectives-title">Learning objectives</h2>
        <ol class="objective-list" lang="${module.language}">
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
        ${module.language === 'en' ? 'Title and learning objectives are translated; the official version is in German. ' : ''}Official module description from the Modulbaukasten of ICT-Berufsbildung Schweiz, version ${module.versionLabel}${module.published ? html`, dated ${module.published}` : ''}.
        StudyMate is an unofficial learning aid.
      </p>
      ${data.officialUrl ? html`<p class="source-link">${officialLink(data.officialUrl, 'View the official description')}</p>` : ''}
    `,
  });

  void showFlashcards(root, data.number, signal);
  watchExercises({ root, data, label, signal, reload, practicePath, isAccount: data.canSave && !isGuest });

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
