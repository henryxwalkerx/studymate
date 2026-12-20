// Bausteine für den Fortschritt, gemeinsam für Dashboard und Fortschrittsseite: Balken, Stand pro
// Handlungsziel, nächster Test und Test readiness. Alle Zahlen kommen fertig vom Server
// (progress in /api/modules/:id, siehe server/practice/progress.js); hier wird nur dargestellt.
// Balken und Ring sind rein optisch (aria-hidden), die Zahl steht immer als Text daneben.
// Breiten über SVG-Attribute: style="width:…" verbietet die Content-Security-Policy.
import { READINESS_ANSWERS, percentDown } from '../../shared/progress.js';
import { html } from './html.js';
import { flame } from './icons.js';

/**
 * Wie ModuleProgress in server/practice/progress.js
 * @typedef {object} Progress
 * @property {string} today
 * @property {number} answered
 * @property {number} correct
 * @property {number | null} accuracy
 * @property {number} streak
 * @property {boolean} streakToday
 * @property {Array<{ day: string, active: boolean | null }>} streakWeek
 * @property {Array<{ day: string, count: number | null }>} week
 * @property {ObjectiveProgress[]} objectives
 * @property {number} overall
 * @property {number} topicsMastered
 * @property {{ date: string, daysLeft: number } | null} test
 * @property {{ state: 'no_date' | 'passed' | 'too_few_answers' | 'ready', answered: number,
 *   recentCorrect: number | null, percent: number | null }} readiness
 */

/**
 * @typedef {object} ObjectiveProgress
 * @property {number} number
 * @property {number} questions
 * @property {number} mastered
 * @property {number} answered
 * @property {number} percent
 * @property {'no_questions' | 'not_started' | 'in_progress' | 'mastered'} status
 * @property {number} added
 * @property {number} revised
 */

const STATUS_TEXT = {
  no_questions: 'No questions yet',
  not_started: 'Not started',
  in_progress: 'In progress',
  mastered: 'Mastered',
};

/** @param {number} count @param {string} one @param {string} many */
export const plural = (count, one, many) => `${count} ${count === 1 ? one : many}`;

/**
 * JJJJ-MM-TT als «Thu 12 Nov 2026»
 * @param {string} isoDate
 */
export function formatDay(isoDate) {
  return new Intl.DateTimeFormat('en-GB', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' })
    .format(new Date(`${isoDate}T00:00:00Z`));
}

/**
 * Waagrechter Balken, 0–100.
 * @param {number} percent
 * @param {string} [tone] Farbklasse: primary oder success
 */
export function bar(percent, tone = 'primary') {
  const width = Math.max(0, Math.min(100, percent));
  return html`<svg class="bar bar-${tone}" viewBox="0 0 100 8" preserveAspectRatio="none" aria-hidden="true" focusable="false"><rect class="bar-track" width="100" height="8"></rect><rect class="bar-fill" width="${width}" height="8"></rect></svg>`;
}

const DAY_NAMES = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];

/** Die Flamme wächst mit der Serie: ab 1, 3, 7 und 14 Tagen */
export const flameLevel = (/** @type {number} */ streak) => [1, 3, 7, 14].filter((from) => streak >= from).length;

/**
 * Lernserie: grosse Flamme mit den Tagen in Folge, daneben eine Flamme pro Tag dieser Woche. Es
 * zählen Tage mit mindestens einer beantworteten Frage, über alle Module.
 * @param {Progress} progress
 */
export function streakPanel({ streak, streakToday, streakWeek, today }) {
  const note = streakToday
    ? "You've practised today. Come back tomorrow to keep it going."
    : streak > 0 ? 'Answer a question today to keep your streak.' : 'Answer a question today to light your first flame.';
  return html`
    <div class="streak" role="group" aria-label="Learning streak">
      <span class="streak-flame flame-level-${flameLevel(streak)}${streakToday ? ' is-lit' : ''}">${flame}</span>
      <div class="streak-words">
        <p class="streak-title">${streak > 0 ? `${streak}-day streak` : 'No streak yet'}</p>
        <p class="streak-note">${note}</p>
      </div>
      <ol class="streak-week">
        ${streakWeek.map(({ day, active }, index) => html`
          <li class="streak-day${active ? ' is-lit' : ''}${day === today ? ' is-today' : ''}">
            ${flame}<span class="streak-day-name" aria-hidden="true">${DAY_NAMES[index].slice(0, 2)}</span>
            <span class="visually-hidden">${DAY_NAMES[index]}: ${active === null ? 'still to come' : active ? 'practised' : day === today ? 'not yet' : 'no practice'}</span>
          </li>`)}
      </ol>
    </div>`;
}

/**
 * Stand eines Handlungsziels: Zustand, Zahl und Balken; dazu, warum neue Fragen ihn senken.
 * @param {ObjectiveProgress} objective
 */
export function objectiveStanding(objective) {
  if (objective.status === 'no_questions') {
    return html`<div class="objective-progress" lang="en"><span class="chip status-chip status-no_questions">${STATUS_TEXT.no_questions}</span></div>`;
  }
  return html`
    <div class="objective-progress" lang="en">
      <p class="objective-figures">
        <span class="chip status-chip status-${objective.status}">${STATUS_TEXT[objective.status]}</span>
        <span>${objective.percent}% · ${objective.mastered} of ${plural(objective.questions, 'question', 'questions')} mastered</span>
      </p>
      ${bar(objective.percent, objective.status === 'mastered' ? 'success' : 'primary')}
      ${changeNote(objective)}
    </div>`;
}

/**
 * Warum der Stand niedriger ist als erwartet: neue Fragen (nur wenn schon etwas gemeistert ist,
 * sonst senken sie nichts) und geänderte Fragen, die wieder als neu beginnen.
 * @param {ObjectiveProgress} objective
 */
function changeNote(objective) {
  const notes = [];
  if (objective.added > 0 && objective.mastered > 0) {
    notes.push(objective.added === 1
      ? "1 question was added after you started this objective. It's included in the share, so the share is lower until you've mastered it."
      : `${objective.added} questions were added after you started this objective. They're included in the share, so the share is lower until you've mastered them.`);
  }
  if (objective.revised > 0) {
    notes.push(objective.revised === 1
      ? "1 question was changed after you'd answered it. A changed question starts again as new."
      : `${objective.revised} questions were changed after you'd answered them. A changed question starts again as new.`);
  }
  return notes.length > 0 ? html`<p class="objective-added">${notes.join(' ')}</p>` : '';
}

/**
 * Tage bis zum Test als kurzer Text: «in 12 days», «tomorrow», «today»
 * @param {number} daysLeft
 */
export function inDays(daysLeft) {
  if (daysLeft === 0) return 'today';
  if (daysLeft === 1) return 'tomorrow';
  return `in ${daysLeft} days`;
}

/**
 * «12 days left», «1 day left», «Your test is today»
 * @param {number} daysLeft
 */
export function daysLeftText(daysLeft) {
  return daysLeft === 0 ? 'Your test is today' : `${plural(daysLeft, 'day', 'days')} left`;
}

/**
 * Die offengelegte Formel der Test readiness.
 * @param {Progress} progress mit readiness.state «ready»
 */
export function readinessFormula(progress) {
  const recentCorrect = progress.readiness.recentCorrect ?? 0;
  return `Overall progress ${progress.overall}% × ${recentCorrect} of your last ${READINESS_ANSWERS} answers correct `
    + `(${percentDown(recentCorrect, READINESS_ANSWERS)}%) = ${progress.readiness.percent}%, rounded down.`;
}

/**
 * Warum es (noch) keine Test readiness gibt; null, wenn es eine gibt.
 * @param {Progress} progress
 * @param {string} label z. B. M123
 */
export function readinessMissing(progress, label) {
  const { state, answered } = progress.readiness;
  if (state === 'too_few_answers') {
    return `Answer at least ${READINESS_ANSWERS} questions in ${label} to see your test readiness. You've answered ${answered} so far.`;
  }
  if (state === 'no_date' || state === 'passed') {
    // Die Bedingung mit den Antworten nur nennen, solange sie noch fehlt
    const more = answered < READINESS_ANSWERS ? ` and answered at least ${READINESS_ANSWERS} questions in ${label}` : '';
    return `Test readiness appears once you've set the date of your next test${more}.`;
  }
  return null;
}

/**
 * Link zum Datumsfeld auf dem Dashboard, solange kein gültiges Datum gesetzt ist; sonst null.
 * @param {Progress} progress
 * @param {string} href
 */
export function testDateLink(progress, href) {
  const { state } = progress.readiness;
  if (state === 'no_date') return html`<a class="text-link" href="${href}" data-action="set-date">Set your test date</a>`;
  if (state === 'passed') return html`<a class="text-link" href="${href}" data-action="set-date">Your test date has passed – set the next one</a>`;
  return null;
}
