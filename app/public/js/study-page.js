// Gemeinsamer Rahmen der Seiten mit festen Inhalten (schriftlicher Teil, Begriffe): laden,
// Fehler mit neuem Versuch, ehrlicher Hinweis, wenn es zum Modul nichts gibt.
import { moduleLabel, modulePath } from '../../shared/modules.js';
import { html, renderHtml } from './html.js';
import { icons } from './icons.js';
import { enterStudyMode, modeMenu } from './study-top.js';
import { unavailableMessage } from './views/module.js';

/**
 * @typedef {object} StudyContent
 * @property {import('./views/module.js').ModuleLookup['state']} state
 * @property {string | null} title
 * @property {string} titleLanguage
 * @property {Array<{ key: string, language: string, objective: number, prompt: string, modelAnswer: string, keyPoints: string[] }>} written
 * @property {Array<{ key: string, language: string, term: string, abbreviation: string | null, explanation: string }>} terms
 */

/**
 * Seite unverändert weiterführen (An- oder Abmelden in einem anderen Tab): Nur der Kopf wird neu verdrahtet.
 * @param {HTMLElement} root
 * @param {string} number
 * @returns {() => void} Aufräumen
 */
export function keepStudyPage(root, number) {
  const controller = new AbortController();
  const leaveStudyMode = enterStudyMode(root, number, controller.signal);
  return () => {
    controller.abort();
    leaveStudyMode();
  };
}

/**
 * @param {HTMLElement} root
 * @param {string} number
 * @param {object} page
 * @param {'written' | 'terms'} page.mode
 * @param {string} page.heading
 * @param {string} page.missing Satz, wenn es zu diesem Modul noch nichts gibt, z. B. «There are no key terms for»
 * @param {(content: StudyContent) => number} page.count
 * @param {(body: HTMLElement, content: StudyContent, page: { counter: HTMLElement, progress: HTMLProgressElement, signal: AbortSignal }) => void} page.draw
 *   counter und progress: Stand im Kopf, beide anfangs leer bzw. verborgen
 * @returns {() => void} Aufräumen
 */
export function showStudyPage(root, number, { mode, heading, missing, count, draw }) {
  const label = moduleLabel(number);
  const controller = new AbortController();
  document.title = `${heading} ${label} · StudyMate`;
  renderHtml(root, html`
    <div class="page study-page">
      <div class="study-top">
        ${modeMenu(mode)}
        <div class="study-top-middle">
          <p class="practice-counter" aria-hidden="true"></p>
          <h1 class="practice-title" tabindex="-1">${heading}</h1>
          <p class="study-lead">${label}</p>
        </div>
        <a class="btn btn-ghost study-exit" href="${modulePath(number)}">${icons.cross}<span class="visually-hidden">Back to module</span></a>
      </div>
      <progress class="practice-progress study-line" max="1" value="0" aria-label="Cards sorted" hidden></progress>
      <p class="module-status" role="status">Loading…</p>
      <p class="search-message search-error module-alert" role="alert"></p>
      <div class="study-body"></div>
    </div>`);
  const lead = /** @type {HTMLElement} */ (root.querySelector('.study-lead'));
  const status = /** @type {HTMLElement} */ (root.querySelector('.module-status'));
  const alert = /** @type {HTMLElement} */ (root.querySelector('.module-alert'));
  const body = /** @type {HTMLElement} */ (root.querySelector('.study-body'));

  const counter = /** @type {HTMLElement} */ (root.querySelector('.practice-counter'));
  const progress = /** @type {HTMLProgressElement} */ (root.querySelector('.study-line'));
  const { signal } = controller;
  const leaveStudyMode = enterStudyMode(root, number, signal);

  const load = async () => {
    status.textContent = 'Loading…';
    alert.textContent = '';
    renderHtml(body, html``);
    try {
      const res = await fetch(`/api/modules/${number}/study`, { cache: 'no-store', signal });
      if (!res.ok) throw new Error(`Status ${res.status}`);
      const content = /** @type {StudyContent} */ (await res.json());
      status.textContent = '';
      if (content.title) renderHtml(lead, html`${label} - <span lang="${content.titleLanguage}">${content.title}</span>`);
      if (content.state !== 'ready') renderHtml(body, html`<p>${unavailableMessage(content.state, label)}</p>`);
      else if (count(content) === 0) renderHtml(body, html`<p>${missing} ${label} yet.</p>`);
      else draw(body, content, { counter, progress, signal });
    } catch (error) {
      if (signal.aborted) return;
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
  return () => {
    controller.abort();
    leaveStudyMode();
  };
}
