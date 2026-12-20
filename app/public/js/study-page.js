// Gemeinsamer Rahmen der Seiten mit festen Inhalten (schriftlicher Teil, Begriffe): laden,
// Fehler mit neuem Versuch, ehrlicher Hinweis, wenn es zum Modul nichts gibt.
import { moduleLabel, modulePath } from '../../shared/modules.js';
import { html, renderHtml } from './html.js';
import { unavailableMessage } from './views/module.js';

/**
 * @typedef {object} StudyContent
 * @property {import('./views/module.js').ModuleLookup['state']} state
 * @property {string | null} title
 * @property {Array<{ key: string, objective: number, prompt: string, modelAnswer: string, keyPoints: string[] }>} written
 * @property {Array<{ key: string, term: string, abbreviation: string | null, explanation: string }>} terms
 */

/**
 * @param {HTMLElement} root
 * @param {string} number
 * @param {object} page
 * @param {string} page.heading
 * @param {string} page.missing Satz, wenn es zu diesem Modul noch nichts gibt, z. B. «There are no key terms for»
 * @param {(content: StudyContent) => number} page.count
 * @param {(body: HTMLElement, content: StudyContent) => void} page.draw
 * @returns {() => void} Aufräumen
 */
export function showStudyPage(root, number, { heading, missing, count, draw }) {
  const label = moduleLabel(number);
  const controller = new AbortController();
  document.title = `${heading} ${label} · StudyMate`;
  renderHtml(root, html`
    <div class="page module-page">
      <a class="back-link" href="${modulePath(number)}">Back to module</a>
      <h1 class="display-title module-title" tabindex="-1">${heading}</h1>
      <p class="lead study-lead">${label}</p>
      <p class="module-status" role="status">Loading…</p>
      <p class="search-message search-error module-alert" role="alert"></p>
      <div class="study-body"></div>
    </div>`);
  const lead = /** @type {HTMLElement} */ (root.querySelector('.study-lead'));
  const status = /** @type {HTMLElement} */ (root.querySelector('.module-status'));
  const alert = /** @type {HTMLElement} */ (root.querySelector('.module-alert'));
  const body = /** @type {HTMLElement} */ (root.querySelector('.study-body'));

  const load = async () => {
    status.textContent = 'Loading…';
    alert.textContent = '';
    renderHtml(body, html``);
    try {
      const res = await fetch(`/api/modules/${number}/study`, { cache: 'no-store', signal: controller.signal });
      if (!res.ok) throw new Error(`Status ${res.status}`);
      const content = /** @type {StudyContent} */ (await res.json());
      status.textContent = '';
      if (content.title) renderHtml(lead, html`${label} - <span lang="de">${content.title}</span>`);
      if (content.state !== 'ready') renderHtml(body, html`<p>${unavailableMessage(content.state, label)}</p>`);
      else if (count(content) === 0) renderHtml(body, html`<p>${missing} ${label} yet.</p>`);
      else draw(body, content);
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
