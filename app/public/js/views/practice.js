// Üben: eine Frage pro Bildschirm, vier Optionen. Ein Klick auf eine Option gibt die Antwort ab;
// danach Auswertung mit Erklärung und Handlungsziel, «Next question»; am Rundenende eine kurze
// Zusammenfassung. «I don't know» zählt als falsch und zeigt die Lösung. Hinweise: «Again»
// (Wiederholung am Rundenende) und «Review» (gemeisterte Frage zur Auffrischung).
// Bewertet wird nur auf dem Server. Jede Antwort geht über den Antwort-Sender (eine Kennung pro
// Antwort, weitere Versuche, übersteht ein Neuladen). Starten und Weitermachen ist derselbe Aufruf.
// Tastatur: 1–4 oder A–D antwortet, solange der Fokus auf einer Option steht, sonst Enter oder
// Leertaste auf der Option. Danach steht der Fokus auf «Next question», bei einer neuen Frage auf ihrer Überschrift.
import { moduleLabel, modulePath } from '../../../shared/modules.js';
import { createAnswerSender } from '../answer-sender.js';
import { html, renderHtml } from '../html.js';
import { icons } from '../icons.js';
import { showNotice } from '../notice.js';
import { streakPanel } from '../progress-parts.js';
import { continueAsGuest, describeSession, guestErrorText } from '../session.js';
import { leave } from '../study-motion.js';
import { enterStudyMode, modeMenu } from '../study-top.js';

export const title = 'Practice';

const NUMBERS = ['1', '2', '3', '4'];
const LETTER_KEYS = ['A', 'B', 'C', 'D'];

/** @typedef {import('../answer-sender.js').Outcome} Outcome */

/**
 * Frage ohne Lösung (wie OpenQuestion in server/practice/rounds.js)
 * @typedef {object} OpenQuestion
 * @property {number} position
 * @property {boolean} isRetry
 * @property {boolean} isReview
 * @property {'de' | 'en'} language
 * @property {string} prompt
 * @property {string[]} options
 * @property {string | null} hint
 * @property {{ number: number, text: string | null, language: 'de' | 'en' }} objective
 * @property {'dev' | 'ai' | 'sheet'} origin
 * @property {string | null} [sheetName] Dateiname des Arbeitsblatts
 * @property {boolean} reviewed
 */

/**
 * @typedef {OpenQuestion & {
 *   chosen: number | null, dontKnow: boolean, correctChoice: number, correct: boolean, explanation: string,
 *   stageBefore: number, stageAfter: number, repeatsLater: boolean,
 * }} AnswerResult
 */

/**
 * @typedef {object} RoundView
 * @property {string} id
 * @property {string} module
 * @property {number | null} objective
 * @property {number} total
 * @property {number} answered
 * @property {number} correct
 * @property {boolean} finished
 * @property {boolean} abandoned
 * @property {OpenQuestion | null} current
 * @property {AnswerResult | null} last
 * @property {{ answered: number, correct: number,
 *   objectives: Array<{ number: number, text: string | null, answered: number, correct: number }> } | null} summary
 */

/** @typedef {{ number: number, total: number, answered: number }} Place Nummer der Frage, Einträge, beantwortet */

/**
 * Was die Seite vor dem Start vom Modul braucht (aus /api/modules/:id, siehe views/module.js)
 * @typedef {object} ModuleInfo
 * @property {'ready' | 'not_prepared' | 'not_in_pilot' | 'unknown' | 'no_catalog'} state
 * @property {{ objectives: Array<{ number: number }> } | null} module
 * @property {{ total: number, byObjective: Record<string, number> } | null} practice
 * @property {boolean} canSave
 */

/** @param {number} count @param {string} one @param {string} many */
const plural = (count, one, many) => `${count} ${count === 1 ? one : many}`;

/** localStorage kann schon beim Zugriff werfen (gesperrte Website-Daten): dann ohne Ablage */
function safeStorage() {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

/** Ein Sender für alle Übungsseiten des Tabs: Er kennt auch eine offene Antwort von vor dem Neuladen. */
const sender = createAnswerSender({
  fetch: (input, init) => fetch(input, init),
  storage: safeStorage(),
  sleep: (ms) => new Promise((resolve) => {
    setTimeout(resolve, ms);
  }),
  randomUUID: () => crypto.randomUUID(),
});

/**
 * Gibt eine Antwort ab. Ist noch eine ältere offen (z. B. aus einem anderen Tab, dessen Senden
 * scheiterte), geht zuerst sie hinaus: Der Sender hält höchstens eine.
 * @param {{ roundId: string, position: number, choice: number | null }} answer
 * @returns {Promise<Outcome>}
 */
async function deliver(answer) {
  const open = sender.pending();
  if (open && (open.roundId !== answer.roundId || open.position !== answer.position)) {
    const earlier = await sender.resend();
    if (earlier?.status === 'failed') return earlier;
  }
  try {
    return await sender.send(answer);
  } catch {
    // Inzwischen hat ein anderer Tab eine Antwort abgelegt: «Try again» schickt zuerst sie
    return { status: 'failed' };
  }
}

/**
 * @param {HTMLElement} root
 * @param {Record<string, string>} params
 */
export function show(root, params) {
  const number = params.id;
  const label = moduleLabel(number);
  // ?objective=2: nur dieses Handlungsziel
  const objectiveParam = new URLSearchParams(location.search).get('objective');
  const objective = objectiveParam !== null && /^[1-9]\d{0,2}$/.test(objectiveParam) ? Number(objectiveParam) : null;
  const controller = new AbortController();
  const { signal } = controller;
  document.title = `Practice ${label} · StudyMate`;

  renderHtml(root, html`
    <div class="page practice-page">
      <div class="study-top">
        ${modeMenu('practice')}
        <div class="study-top-middle">
          <p class="practice-counter" aria-hidden="true"></p>
          <h1 class="practice-title" tabindex="-1">Practice ${label}${objective ? html`<span class="practice-filter"> · Objective ${objective}</span>` : ''}</h1>
        </div>
        <a class="btn btn-ghost study-exit" href="${modulePath(number)}">${icons.cross}<span class="visually-hidden">Exit practice</span></a>
      </div>
      <div class="round-bar" hidden>
        <div class="round-track">
          <progress class="practice-progress" max="1" value="0" aria-label="Round progress"></progress>
          <span class="round-count round-done" aria-hidden="true"></span>
        </div>
        <span class="round-count round-total" aria-hidden="true"></span>
      </div>
      <p class="lead practice-status" role="status">Loading questions…</p>
      <div class="practice-body"></div>
    </div>
  `);
  const counter = /** @type {HTMLElement} */ (root.querySelector('.practice-counter'));
  const progress = /** @type {HTMLProgressElement} */ (root.querySelector('.practice-progress'));
  const bar = /** @type {HTMLElement} */ (root.querySelector('.round-bar'));
  const barDone = /** @type {HTMLElement} */ (root.querySelector('.round-done'));
  const barTotal = /** @type {HTMLElement} */ (root.querySelector('.round-total'));
  const leaveStudyMode = enterStudyMode(root, number, signal);
  const status = /** @type {HTMLElement} */ (root.querySelector('.practice-status'));
  const body = /** @type {HTMLElement} */ (root.querySelector('.practice-body'));

  /**
   * Kopf: «Question 3 of 10» und Balken; null: beides weg (Rundenende, Fehler)
   * @param {Place | null} place
   * @param {'right' | 'wrong' | ''} [result] färbt den Balken bis zur nächsten Frage
   */
  const setProgress = (place, result = '') => {
    counter.textContent = place ? `Question ${place.number} of ${place.total}` : '';
    bar.hidden = !place;
    if (!place) return;
    bar.dataset.result = result;
    // Über das CSSOM, nicht als style="…" (das verbietet die CSP)
    bar.style.setProperty('--done', String(place.total ? place.answered / place.total : 0));
    barDone.textContent = String(place.answered);
    barTotal.textContent = String(place.total);
    progress.max = place.total;
    progress.value = place.answered;
  };

  /**
   * Inhalt unter dem Kopf ersetzen. Lag der Fokus darin, geht er auf das Element mit data-focus
   * (sonst die Überschrift der Seite), damit er nicht verloren geht.
   * @param {import('../html.js').SafeHtml} content
   * @param {{ focus?: boolean }} [options] focus: Fokus in jedem Fall setzen und nach oben (neue Frage)
   */
  const render = (content, { focus = false } = {}) => {
    const hadFocus = body.contains(document.activeElement);
    renderHtml(body, content);
    if (!focus && !hadFocus) return;
    const target = body.querySelector('[data-focus]') ?? root.querySelector('h1');
    if (target instanceof HTMLElement) target.focus({ preventScroll: true });
    if (focus) window.scrollTo({ top: 0, left: 0, behavior: 'instant' });
  };

  /** @param {string} message @param {{ retry?: () => void }} [options] */
  const showProblem = (message, { retry } = {}) => {
    status.textContent = '';
    setProgress(null);
    render(html`
      <div class="status-box status-box-problem" role="alert" tabindex="-1" data-focus>
        <p>${message}</p>
        <div class="practice-actions">
          ${retry ? html`<button class="btn btn-secondary" type="button" data-action="retry">Try again</button>` : ''}
          <a class="text-link" href="${modulePath(number)}">Back to module</a>
        </div>
      </div>
    `);
    if (retry) body.querySelector('[data-action="retry"]')?.addEventListener('click', retry);
  };

  /** Ohne Session gibt es nichts zu speichern: als Gast weiter oder anmelden */
  const showNeedsSession = () => {
    status.textContent = '';
    setProgress(null);
    render(html`
      <div class="panel practice-panel">
        <p>StudyMate saves your answers, so questions you miss come back later. Continue as a guest or sign in to practise.</p>
        <div class="practice-actions">
          <button class="btn btn-primary" type="button" data-action="guest" data-focus>Continue as a guest</button>
          <a class="text-link" href="/login">Sign in</a>
        </div>
        <p class="field-error" id="practice-guest-error" role="alert"></p>
      </div>
    `);
    const button = /** @type {HTMLButtonElement} */ (body.querySelector('[data-action="guest"]'));
    const error = /** @type {HTMLElement} */ (body.querySelector('#practice-guest-error'));
    button.addEventListener('click', async () => {
      if (button.getAttribute('aria-disabled') === 'true') return;
      // aria-disabled statt disabled: Der Fokus bleibt auf dem Knopf
      button.setAttribute('aria-disabled', 'true');
      button.textContent = 'Continuing as a guest…';
      error.textContent = '';
      try {
        const session = await continueAsGuest();
        if (signal.aborted) return;
        showNotice(describeSession(session));
        await load({ focus: true });
      } catch (problem) {
        if (signal.aborted) return;
        button.removeAttribute('aria-disabled');
        button.textContent = 'Continue as a guest';
        error.textContent = guestErrorText(problem);
      }
    });
  };

  /** @param {'no_questions' | 'all_mastered'} reason */
  const showNoRound = (reason) => {
    status.textContent = '';
    setProgress(null);
    const scope = objective ? `objective ${objective} of ${label}` : label;
    render(html`
      <div class="panel practice-panel" tabindex="-1" data-focus>
        ${reason === 'no_questions'
          ? html`<p>There are no questions for ${objective ? `objective ${objective}` : 'this module'} yet.</p>`
          : html`<p>You've mastered every question in ${scope}.</p>
            <p class="practice-note">Mastered questions come back for review 7 days after you last answered them.</p>`}
        <div class="practice-actions">
          <a class="btn btn-primary" href="${modulePath(number)}">Back to module</a>
        </div>
      </div>
    `);
  };

  /**
   * Die Runde gibt es nicht mehr oder sie ist abgebrochen (eine andere Auswahl, z. B. in einem
   * anderen Tab): Die Antwort zählt nicht. Eine neue Runde erst auf Wunsch, sonst beendete dieser
   * Tab gleich die Runde im anderen.
   */
  const showRoundEnded = () => {
    status.textContent = '';
    setProgress(null);
    render(html`
      <div class="panel practice-panel" tabindex="-1" data-focus>
        <p>Your answer wasn't saved: this round has ended, maybe because a new round was started in another tab.</p>
        <div class="practice-actions">
          <button class="btn btn-primary" type="button" data-action="restart">Start a new round</button>
          <a class="text-link" href="${modulePath(number)}">Back to module</a>
        </div>
      </div>
    `, { focus: true });
    body.querySelector('[data-action="restart"]')?.addEventListener('click', () => void load({ focus: true }));
  };

  /** @param {RoundView} round @param {{ focus?: boolean }} [options] */
  const showRound = (round, { focus = false } = {}) => {
    status.textContent = '';
    if (round.current && !round.finished) {
      showQuestion(round.id, round.current, { number: round.answered + 1, total: round.total, answered: round.answered }, { focus });
    } else {
      showSummary(round);
    }
  };

  /** @param {RoundView} round */
  const showSummary = (round) => {
    setProgress(null);
    const summary = round.summary ?? { answered: round.answered, correct: round.correct, objectives: [] };
    render(html`
      <section class="panel practice-panel" aria-labelledby="summary-title">
        <h2 class="panel-title" id="summary-title" tabindex="-1" data-focus>Round complete</h2>
        <p>You got ${summary.correct} of ${plural(summary.answered, 'answer', 'answers')} right.</p>
        ${summary.objectives.length > 1 ? html`
          <ul class="summary-list">
            ${summary.objectives.map((item) => html`
              <li><span class="summary-objective">Objective ${item.number}:</span> ${item.correct} of ${item.answered} right</li>`)}
          </ul>` : ''}
        <div class="streak-slot streak-slot-new"></div>
        <div class="practice-actions">
          <button class="btn btn-primary" type="button" data-action="again">Practise again</button>
          <a class="btn btn-secondary" href="${modulePath(number, 'progress')}">See my progress</a>
          <a class="text-link" href="${modulePath(number)}">Back to module</a>
        </div>
      </section>
    `, { focus: true });
    body.querySelector('[data-action="again"]')?.addEventListener('click', () => void load({ focus: true }));
    void showStreak(/** @type {HTMLElement} */ (body.querySelector('.streak-slot')));
  };

  /** Lernserie am Rundenende; ohne Antwort des Servers bleibt der Platz leer. @param {HTMLElement} slot */
  const showStreak = async (slot) => {
    try {
      const res = await fetch(`/api/modules/${number}`, { cache: 'no-store', credentials: 'same-origin', signal });
      if (!res.ok) return;
      const { progress: standing } = /** @type {import('./module.js').ModuleLookup} */ (await res.json());
      if (standing && standing.streak > 0) renderHtml(slot, streakPanel(standing));
    } catch {
      // Die Zusammenfassung steht schon da
    }
  };

  /**
   * Eine Frage. Mit given steht ihre Auswertung gleich da (Antwort von vor dem Neuladen).
   * @param {string} roundId
   * @param {OpenQuestion} question
   * @param {Place} place
   * @param {{ focus?: boolean, given?: { result: AnswerResult, after: RoundView } }} [options]
   */
  const showQuestion = (roundId, question, place, { focus = false, given } = {}) => {
    setProgress(place);
    render(html`
      <section class="question-card" aria-labelledby="question-title">
        <div class="question-tags" id="question-tags">
          <span class="chip chip-objective">Objective ${question.objective.number}</span>
          <span class="chip chip-source"><span>${question.origin === 'sheet' ? html`from your sheet${question.sheetName ? html` · <bdi>${question.sheetName}</bdi>` : ''}` : 'from the module'}</span></span>
          ${question.isRetry ? html`<span class="chip chip-again">Again</span>` : ''}
          ${question.isReview ? html`<span class="chip chip-review">Review</span>` : ''}
          ${question.origin !== 'sheet' && !question.reviewed ? html`<span class="chip">Written by AI – not reviewed</span>` : ''}
        </div>
        <h2 class="question-title" id="question-title" tabindex="-1" aria-describedby="question-tags" data-focus><span class="visually-hidden">Question ${place.number} of ${place.total}: </span><span lang="${question.language}">${question.prompt}</span></h2>
        <div class="answer-prompt" aria-live="polite"><p>Choose the right answer</p></div>
        <div class="answer-options" role="group" aria-labelledby="question-title">
          ${question.options.map((option, index) => html`
            <button class="answer-option" type="button" aria-pressed="false">
              <span class="answer-mark"><span class="answer-number">${NUMBERS[index]}</span></span>
              <span class="answer-text" lang="${question.language}">${option}</span>
              <span class="visually-hidden answer-result"></span>
            </button>`)}
        </div>
        <div class="hint-area" id="hint-area" aria-live="polite"></div>
        <div class="feedback-area" aria-live="polite"></div>
        <div class="question-actions">
          ${question.hint ? html`<button class="btn btn-ghost" type="button" data-action="hint" aria-expanded="false" aria-controls="hint-area">${icons.bulb}Hint</button>` : ''}
          <button class="btn btn-ghost question-skip" type="button" data-action="dont-know">I don't know</button>
        </div>
      </section>
    `, { focus });

    const card = /** @type {HTMLElement} */ (body.querySelector('.question-card'));
    const group = /** @type {HTMLElement} */ (card.querySelector('.answer-options'));
    const buttons = /** @type {HTMLButtonElement[]} */ ([...card.querySelectorAll('.answer-option')]);
    const hintArea = /** @type {HTMLElement} */ (card.querySelector('.hint-area'));
    const prompt = /** @type {HTMLElement} */ (card.querySelector('.answer-prompt'));
    const feedback = /** @type {HTMLElement} */ (card.querySelector('.feedback-area'));
    const actions = /** @type {HTMLElement} */ (card.querySelector('.question-actions'));
    const hintButton = card.querySelector('[data-action="hint"]');
    const dontKnowButton = /** @type {HTMLButtonElement} */ (card.querySelector('[data-action="dont-know"]'));
    /** Antwort gegeben: Die Wahl steht fest, auch wenn das Senden noch läuft oder scheiterte */
    let committed = false;
    let busy = false;

    /** Die Option steht fest und geht gleich an den Server. @param {number} index */
    const choose = (index) => {
      if (committed) return;
      buttons.forEach((button, i) => button.setAttribute('aria-pressed', String(i === index)));
      void submit(index);
    };
    buttons.forEach((button, index) => button.addEventListener('click', () => choose(index)));

    hintButton?.addEventListener('click', () => {
      const open = hintButton.getAttribute('aria-expanded') === 'true';
      hintButton.setAttribute('aria-expanded', String(!open));
      if (open) hintArea.replaceChildren();
      else renderHtml(hintArea, html`<p class="hint-box"><b>Hint:</b> <span lang="${question.language}">${question.hint}</span></p>`);
    });

    // Nur in der Gruppe der Optionen: Einzelne Tasten anderswo (z. B. von der Spracheingabe
    // getippt) wählen nichts aus (WCAG 2.1.4), wie im Prototyp
    group.addEventListener('keydown', (event) => {
      if (committed || event.altKey || event.ctrlKey || event.metaKey) return;
      const letter = LETTER_KEYS.indexOf(event.key.toUpperCase());
      const index = letter >= 0 ? letter : NUMBERS.indexOf(event.key);
      if (index < 0 || index >= buttons.length) return;
      event.preventDefault();
      buttons[index].focus();
      choose(index);
    });

    dontKnowButton.addEventListener('click', () => {
      if (!committed) void submit(null, dontKnowButton);
    });

    /**
     * @param {number | null} choice null: «I don't know»
     * @param {HTMLButtonElement} [button] zeigt «Checking…», solange das Senden läuft
     */
    const submit = async (choice, button) => {
      if (busy) return;
      busy = true;
      committed = true;
      const text = button?.textContent ?? '';
      // aria-disabled statt disabled: Der Fokus bleibt, wo er ist
      for (const control of [...buttons, dontKnowButton]) control.setAttribute('aria-disabled', 'true');
      if (button) button.textContent = 'Checking…';
      // Dauert es, steht es auch in der Live-Region: Der Fokus liegt oft auf der Option, nicht auf dem Knopf
      const slow = setTimeout(() => renderHtml(feedback, html`<p class="practice-note">Checking your answer…</p>`), 500);
      const outcome = await deliver({ roundId, position: question.position, choice });
      clearTimeout(slow);
      if (signal.aborted) return;
      busy = false;
      if (outcome.status === 'ok') {
        showResult(/** @type {AnswerResult} */ (/** @type {unknown} */ (outcome.result)),
          /** @type {RoundView} */ (/** @type {unknown} */ (outcome.round)));
        return;
      }
      if (button) button.textContent = text;
      if (outcome.status !== 'failed') {
        handleUnsent(outcome);
        return;
      }
      // Die Antwort ist gegeben und kann schon angekommen sein: Nur das Senden wird wiederholt
      renderHtml(feedback, html`<p class="field-error" role="alert">Your answer couldn't be sent. Check your connection and try again.</p>`);
      renderHtml(actions, html`<button class="btn btn-primary question-main" type="button" data-action="resend">Try again</button>`);
      const retry = /** @type {HTMLButtonElement} */ (actions.querySelector('[data-action="resend"]'));
      retry.addEventListener('click', () => void submit(choice, retry));
      retry.focus();
    };

    /** @param {AnswerResult} result @param {RoundView} after */
    const showResult = (result, after) => {
      committed = true;
      buttons.forEach((button, index) => {
        button.setAttribute('aria-disabled', 'true');
        button.setAttribute('aria-pressed', String(index === result.chosen));
        const right = index === result.correctChoice;
        const mine = index === result.chosen;
        button.classList.toggle('is-right', right);
        button.classList.toggle('is-wrong', mine && !right);
        button.classList.toggle('is-dimmed', !mine && !right);
        const mark = /** @type {HTMLElement} */ (button.querySelector('.answer-mark'));
        const words = /** @type {HTMLElement} */ (button.querySelector('.answer-result'));
        if (right || mine) renderHtml(mark, right ? icons.check : icons.cross);
        // Ergebnis pro Option in Worten: Farbe und Zeichen allein reichen nicht
        words.textContent = right ? (mine ? ', your answer, correct' : ', correct answer') : mine ? ', your answer, incorrect' : '';
      });
      hintArea.replaceChildren();
      const correctNumber = NUMBERS[result.correctChoice];
      renderHtml(prompt, html`<p class="feedback-title ${result.correct ? 'is-right' : result.dontKnow ? '' : 'is-wrong'}">${result.correct ? 'Correct.' : result.dontKnow ? 'Here is the answer.' : 'Not quite - here is why.'}</p>`);
      renderHtml(feedback, html`
        <div class="feedback-box ${result.correct ? 'feedback-correct' : result.dontKnow ? '' : 'feedback-wrong'}">
          ${result.correct ? '' : html`<p class="visually-hidden">The right answer is ${correctNumber}, <span lang="${question.language}">${result.options[result.correctChoice]}</span>.</p>`}
          <p class="feedback-text" lang="${question.language}">${result.explanation}</p>
          <p class="feedback-objective">Learning objective ${result.objective.number}${result.objective.text ? html`: <span lang="${result.objective.language}">${result.objective.text}</span>` : ''}</p>
          ${result.repeatsLater ? html`<p class="feedback-note">This question comes back at the end of the round.</p>` : ''}
        </div>
      `);
      const last = after.finished || !after.current;
      renderHtml(actions, html`
        <button class="btn btn-primary question-main" type="button" data-action="next">${last ? 'See results' : 'Next question'}</button>
        ${result.origin === 'sheet' ? '' : html`
          <details class="report-box">
            <summary class="report-summary">Report a problem</summary>
            <form class="report-form" novalidate>
              <fieldset class="report-reasons">
                <legend>What's wrong with this question?</legend>
                <label class="report-reason"><input type="radio" name="reason" value="wrong_answer"> The marked answer is wrong</label>
                <label class="report-reason"><input type="radio" name="reason" value="unclear"> The question is unclear</label>
                <label class="report-reason"><input type="radio" name="reason" value="other"> Something else</label>
              </fieldset>
              <button class="btn btn-secondary" type="submit">Send report</button>
              <p class="report-status" role="status"></p>
            </form>
          </details>`}
      `);
      const reportForm = actions.querySelector('.report-form');
      if (reportForm instanceof HTMLFormElement) {
        const reportStatus = /** @type {HTMLElement} */ (reportForm.querySelector('.report-status'));
        reportForm.addEventListener('submit', async (event) => {
          event.preventDefault();
          const reason = new FormData(reportForm).get('reason');
          if (!reason) {
            reportStatus.textContent = 'Choose what is wrong first.';
            /** @type {HTMLElement | null} */ (reportForm.querySelector('input'))?.focus();
            return;
          }
          reportStatus.textContent = 'Sending…';
          try {
            const res = await fetch(`/api/practice/rounds/${roundId}/report`, {
              method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ position: result.position, reason }), signal,
            });
            if (!res.ok) throw new Error(`Status ${res.status}`);
            reportStatus.textContent = 'Thanks – your report was saved.';
          } catch {
            if (!signal.aborted) reportStatus.textContent = "Your report couldn't be sent. Check your connection and try again.";
          }
        });
      }
      setProgress({ number: place.number, total: after.total, answered: after.answered }, result.correct ? 'right' : 'wrong');
      const next = /** @type {HTMLButtonElement} */ (actions.querySelector('[data-action="next"]'));
      next.addEventListener('click', async () => {
        if (busy) return;
        busy = true;
        await leave(card);
        if (!signal.aborted) showRound(after, { focus: true });
      });
      if (!given) next.focus();
    };

    if (given) showResult(given.result, given.after);
  };

  /**
   * Die Antwort kam ohne Auswertung zurück: Stand neu zeigen und sagen, warum.
   * @param {Exclude<Outcome, { status: 'ok' | 'failed' }>} outcome
   */
  const handleUnsent = (outcome) => {
    if (outcome.status === 'conflict') {
      const round = /** @type {RoundView | null} */ (/** @type {unknown} */ (outcome.round));
      if (round && !round.abandoned && outcome.error === 'item_removed') {
        showNotice('This question was removed because its worksheet was deleted. Your round goes on without it.');
        showRound(round, { focus: true });
        return;
      }
      if (round && !round.abandoned && (outcome.error === 'not_current' || outcome.error === 'round_finished')) {
        showNotice('This question was already answered, maybe in another tab. Here is where your round stands now.');
        showRound(round, { focus: true });
        return;
      }
      if (outcome.error === 'round_abandoned') {
        showRoundEnded();
        return;
      }
      void load({ focus: true });
      return;
    }
    if (outcome.status === 'gone') {
      showRoundEnded();
      return;
    }
    if (outcome.status === 'unauthorized') {
      showNotice('Your session has ended.', 'problem');
      showNeedsSession();
      return;
    }
    showProblem('Something went wrong. Try again.', { retry: () => void load({ focus: true }) });
  };

  /**
   * Runde starten oder weitermachen (derselbe Aufruf). Eine Antwort, die vor dem Neuladen nicht
   * mehr ankam, geht zuerst hinaus; gehört sie zu dieser Runde, steht ihre Auswertung da.
   * Vorher schlägt die Seite das Modul nach (Antwort immer 200): «nicht bereit», «kein solches
   * Handlungsziel», «noch keine Fragen» und «ohne Session» kommen so ohne Fehlerantwort aus.
   * @param {{ focus?: boolean }} [options]
   */
  const load = async ({ focus = false } = {}) => {
    status.textContent = 'Loading questions…';
    try {
      if (sender.pending()) {
        const earlier = await sender.resend();
        if (signal.aborted) return;
        if (earlier?.status === 'failed') {
          showProblem("Your last answer couldn't be sent yet. Check your connection and try again.", { retry: () => void load({ focus: true }) });
          return;
        }
        if (earlier?.status === 'ok') {
          const after = /** @type {RoundView} */ (/** @type {unknown} */ (earlier.round));
          const result = /** @type {AnswerResult} */ (/** @type {unknown} */ (earlier.result));
          if (after.module === number && after.objective === objective && !after.abandoned && after.last?.position === result.position) {
            status.textContent = '';
            showQuestion(after.id, result, { number: after.answered, total: after.total, answered: after.answered }, { focus, given: { result, after } });
            return;
          }
        }
      }
      const lookup = await fetch(`/api/modules/${number}`, { cache: 'no-store', credentials: 'same-origin', signal });
      if (!lookup.ok) throw new Error(`Status ${lookup.status}`);
      const info = /** @type {ModuleInfo} */ (await lookup.json());
      if (signal.aborted) return;
      if (info.state !== 'ready' || !info.module) return showProblem(`${label} isn't available for practice yet.`);
      if (objective && !info.module.objectives.some((item) => item.number === objective)) {
        return showProblem(`This link doesn't match a learning objective of ${label}.`);
      }
      const questions = objective ? info.practice?.byObjective[String(objective)] ?? 0 : info.practice?.total ?? 0;
      if (questions === 0) return showNoRound('no_questions');
      if (!info.canSave) return showNeedsSession();

      const res = await fetch('/api/practice/rounds', {
        method: 'POST',
        credentials: 'same-origin',
        cache: 'no-store',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(objective ? { module: number, objective } : { module: number }),
        signal,
      });
      if (res.status === 401) return showNeedsSession();
      if (res.status === 404) return showProblem(`${label} isn't available for practice yet.`);
      if (res.status === 400) return showProblem(`This link doesn't match a learning objective of ${label}.`);
      if (!res.ok) throw new Error(`Status ${res.status}`);
      const data = /** @type {{ round: RoundView | null, resumed?: boolean, reason?: 'no_questions' | 'all_mastered' }} */ (await res.json());
      if (signal.aborted) return;
      if (!data.round) return showNoRound(data.reason ?? 'no_questions');
      showRound(data.round, { focus });
      if (data.resumed && data.round.answered > 0 && !data.round.finished) {
        status.textContent = "You're continuing the round you started earlier.";
      }
    } catch (error) {
      if (signal.aborted) return;
      console.error(error);
      showProblem("StudyMate can't be reached. Check your connection and try again.", { retry: () => void load({ focus: true }) });
    }
  };

  if (objectiveParam !== null && objective === null) showProblem(`This link doesn't match a learning objective of ${label}.`);
  else void load();
  return () => {
    controller.abort();
    leaveStudyMode();
  };
}
