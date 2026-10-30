// Fortschritt in einem Modul: beantwortete Fragen, Trefferquote, Tage in Folge, die Woche, Test
// readiness mit offengelegter Formel und der Stand pro Handlungsziel. Aufbau und Texte wie im
// Prototyp (Screen «Progress»), im Lernfluss-Look; ohne «On track» und ohne Prognose: Die Seite
// zeigt nur, was sich aus den Antworten ausrechnen lässt. Die Zahlen kommen aus derselben
// Antwort wie das Dashboard (progress in /api/modules/:id).
import { moduleLabel, modulePath } from '../../../shared/modules.js';
import { READINESS_ANSWERS } from '../../../shared/progress.js';
import { html, renderHtml } from '../html.js';
import { unavailableMessage } from './module.js';
import {
  daysLeftText, formatDay, objectiveStanding, plural, readinessFormula, readinessMissing, testDateLink,
} from '../progress-parts.js';

export const title = 'Progress';

const WEEKDAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
const dayAndMonth = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'long', timeZone: 'UTC' });
/** Umfang des Rings (Radius 52) */
const RING = 2 * Math.PI * 52;

/** @typedef {import('./module.js').ModuleLookup} ModuleLookup */
/** @typedef {import('../progress-parts.js').Progress} Progress */

/**
 * @param {HTMLElement} root
 * @param {Record<string, string>} params
 */
export function show(root, params) {
  const number = params.id;
  const label = moduleLabel(number);
  const controller = new AbortController();
  document.title = `Progress ${label} · StudyMate`;

  renderHtml(root, html`
    <div class="page module-page progress-page">
      <a class="back-link" href="${modulePath(number)}">Back to module</a>
      <h1 class="display-title module-title" tabindex="-1">Progress</h1>
      <p class="lead progress-lead">${label}</p>
      <p class="module-status" role="status">Loading your progress…</p>
      <p class="search-message search-error module-alert" role="alert"></p>
      <div class="progress-body"></div>
    </div>
  `);
  const lead = /** @type {HTMLElement} */ (root.querySelector('.progress-lead'));
  const status = /** @type {HTMLElement} */ (root.querySelector('.module-status'));
  const alert = /** @type {HTMLElement} */ (root.querySelector('.module-alert'));
  const body = /** @type {HTMLElement} */ (root.querySelector('.progress-body'));

  const load = async () => {
    status.textContent = 'Loading your progress…';
    alert.textContent = '';
    renderHtml(body, html``);
    try {
      const res = await fetch(`/api/modules/${number}`, { cache: 'no-store', signal: controller.signal });
      if (!res.ok) throw new Error(`Status ${res.status}`);
      const data = /** @type {ModuleLookup} */ (await res.json());
      status.textContent = '';
      const titleText = data.module?.title ?? data.catalogTitle;
      if (titleText) renderHtml(lead, html`Where you stand in ${label} - <span lang="de">${titleText}</span>.`);
      if (data.state !== 'ready' || !data.module) {
        renderHtml(body, html`
          <p>${unavailableMessage(data.state, label)}</p>
          <div class="module-actions"><a class="btn btn-primary" href="${modulePath(number)}">Back to module</a></div>`);
        return;
      }
      if (!data.progress) {
        renderHtml(body, html`
          <p>Sign in or continue as a guest to practise and see your progress.</p>
          <div class="module-actions">
            <a class="text-link" href="/login">Sign in</a>
            <a class="text-link" href="${modulePath(number)}">Back to module</a>
          </div>`);
        return;
      }
      showProgress(body, data, data.progress, label);
    } catch (error) {
      if (controller.signal.aborted) return;
      console.error(error);
      status.textContent = '';
      alert.textContent = "StudyMate can't be reached. Check your connection and try again.";
      renderHtml(body, html`<div class="module-actions"><button class="btn btn-secondary" type="button" data-action="retry">Try again</button></div>`);
      body.querySelector('[data-action="retry"]')?.addEventListener('click', () => {
        root.querySelector('h1')?.focus();
        void load();
      });
    }
  };
  void load();
  return () => controller.abort();
}

/**
 * @param {HTMLElement} body
 * @param {ModuleLookup} data
 * @param {Progress} progress
 * @param {string} label
 */
function showProgress(body, data, progress, label) {
  const module = /** @type {NonNullable<ModuleLookup['module']>} */ (data.module);
  const count = module.objectives.length;
  const texts = new Map(module.objectives.map((objective) => [objective.number, objective.text]));
  const practicePath = modulePath(data.number, 'practice');
  const questions = data.practice?.byObjective ?? {};
  const readiness = progress.readiness;
  const datePath = `${modulePath(data.number)}#exam-date`;

  renderHtml(body, html`
    ${progress.answered === 0 ? html`<p class="module-note">You haven't answered any questions in ${label} yet.</p>` : ''}

    <section class="progress-stats" aria-labelledby="summary-title">
      <h2 class="visually-hidden" id="summary-title">Summary</h2>
      <ul class="stat-list">
        <li class="stat"><span class="stat-value">${progress.answered}</span><span class="stat-label">Questions answered</span></li>
        <li class="stat">
          ${progress.accuracy === null
            ? html`<span class="stat-value" aria-hidden="true">–</span><span class="stat-label">Answered correctly<span class="visually-hidden">: no answers yet</span></span>`
            : html`<span class="stat-value">${progress.accuracy}%</span><span class="stat-label">Answered correctly</span>
              <span class="stat-note">${progress.correct} of ${progress.answered}</span>`}
        </li>
        <li class="stat"><span class="stat-value">${progress.streak}</span><span class="stat-label">Days in a row</span><span class="stat-note">All modules</span></li>
        <li class="stat stat-test">
          <span class="stat-label">Test readiness</span>
          ${readiness.state === 'ready'
            ? html`<span class="stat-value">${readiness.percent}%</span>`
            : testDateLink(progress, datePath) ?? html`<span class="stat-note">After ${plural(READINESS_ANSWERS, 'answer', 'answers')} (${readiness.answered} so far)</span>`}
        </li>
      </ul>
    </section>

    <div class="progress-grid">
      <section class="panel" aria-labelledby="week-title">
        <h2 class="panel-title" id="week-title">This week</h2>
        <p class="panel-note">Questions answered per day in ${label}.</p>
        ${weekChart(progress)}
      </section>

      <section class="panel" aria-labelledby="readiness-title">
        <h2 class="panel-title" id="readiness-title">Test readiness</h2>
        ${readinessPanel(progress, label, datePath)}
      </section>
    </div>

    <section class="panel" aria-labelledby="mastery-title">
      <h2 class="panel-title" id="mastery-title">Mastery by topic</h2>
      <p class="panel-note">Overall progress ${progress.overall}% · ${progress.topicsMastered} of ${plural(count, 'topic', 'topics')} mastered.
        Practise the weakest ones first.</p>
      <ol class="objective-list" lang="de">
        ${progress.objectives.map((item) => html`
          <li class="objective"><span class="objective-number" aria-hidden="true">${item.number}</span><div class="objective-body">
            <span><span class="visually-hidden" lang="en">Objective ${item.number}: </span>${texts.get(item.number) ?? ''}</span>
            ${objectiveStanding(item)}
            ${questions[String(item.number)] ? html`<a class="text-link objective-practice" lang="en" href="${`${practicePath}?objective=${item.number}`}">Practise<span class="visually-hidden"> objective ${item.number}</span></a>` : ''}
          </div></li>`)}
      </ol>
      <p class="source-note">How it's counted: a question is mastered after two correct answers in different rounds.
        A learning objective is mastered once 80% of its questions are. Overall progress is the average over all
        ${plural(count, 'learning objective', 'learning objectives')}; objectives without questions count as 0%.
        Percentages are rounded down.</p>
    </section>

    <div class="module-actions">
      ${data.practice?.total ? html`<a class="btn btn-primary btn-lg" href="${practicePath}">Start practice</a>` : ''}
      <a class="text-link" href="${modulePath(data.number)}">Back to module</a>
    </div>
  `);
}

/**
 * Woche Mo–So als Säulen. Die Zahl steht über jeder Säule; Screenreader hören pro Tag einen Satz.
 * Künftige Tage bleiben leer.
 * @param {Progress} progress
 */
function weekChart(progress) {
  const max = Math.max(0, ...progress.week.map((day) => day.count ?? 0));
  return html`
    <ol class="week-chart">
      ${progress.week.map((entry, index) => {
        const isToday = entry.day === progress.today;
        const dayName = WEEKDAYS[index];
        const date = dayAndMonth.format(new Date(`${entry.day}T00:00:00Z`));
        // Mindestens ein Strich, sobald es eine Antwort gab
        const height = entry.count && max ? Math.max(4, Math.round((entry.count / max) * 100)) : 0;
        const spoken = entry.count === null
          ? `${dayName}, ${date}: still to come`
          : `${isToday ? 'Today, ' : ''}${dayName}, ${date}: ${plural(entry.count, 'question', 'questions')}`;
        return html`
          <li class="${isToday ? 'week-day is-today' : entry.count === null ? 'week-day is-future' : 'week-day'}">
            <span class="week-count" aria-hidden="true">${entry.count ?? ''}</span>
            <svg class="week-bar" viewBox="0 0 10 100" preserveAspectRatio="none" aria-hidden="true" focusable="false"><rect class="week-bar-track" width="10" height="100"></rect><rect class="week-bar-fill" y="${100 - height}" width="10" height="${height}"></rect></svg>
            <span class="week-name" aria-hidden="true">${dayName.slice(0, 3)}</span>
            <span class="visually-hidden">${spoken}</span>
          </li>`;
      })}
    </ol>`;
}

/**
 * @param {Progress} progress
 * @param {string} label
 * @param {string} datePath
 */
function readinessPanel(progress, label, datePath) {
  const readiness = progress.readiness;
  const test = progress.test;
  if (readiness.state === 'ready' && test) {
    const percent = readiness.percent ?? 0;
    return html`
      <p class="panel-note">Based on your last ${READINESS_ANSWERS} answers.</p>
      <div class="gauge-row">
        <div class="gauge">
          <svg viewBox="0 0 120 120" aria-hidden="true" focusable="false">
            <circle class="gauge-track" cx="60" cy="60" r="52"></circle>
            ${percent > 0 ? html`<circle class="gauge-fill" cx="60" cy="60" r="52" transform="rotate(-90 60 60)"
              stroke-dasharray="${`${((percent / 100) * RING).toFixed(1)} ${RING.toFixed(1)}`}"></circle>` : ''}
          </svg>
          <span class="gauge-value">${percent}%</span>
        </div>
        <div class="gauge-text">
          <p class="gauge-days">${daysLeftText(test.daysLeft)}</p>
          <p>Test on ${formatDay(test.date)}.</p>
        </div>
      </div>
      <p class="readiness-formula">${readinessFormula(progress)}</p>`;
  }
  return html`
    ${testDateLink(progress, datePath) ?? (test ? html`
      <p class="gauge-days">${daysLeftText(test.daysLeft)}</p>
      <p>Test on ${formatDay(test.date)}.</p>` : '')}
    ${readiness.state === 'passed' && test ? html`<p>Your last test date was ${formatDay(test.date)}.</p>` : ''}
    <p class="panel-note">${readinessMissing(progress, label)}</p>`;
}
