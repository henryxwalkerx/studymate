// Schriftlicher Teil: offene Fragen mit Musterlösung und Punkten zum Selbstprüfen. Es läuft keine
// KI: Niemand bewertet die Antwort, und sie verlässt den Browser nicht (das sagt die Seite auch).
import { html, renderHtml } from '../html.js';
import { keepStudyPage, showStudyPage } from '../study-page.js';

export const title = 'Written part';

/**
 * @param {HTMLElement} root
 * @param {Record<string, string>} params
 * @param {{ refresh?: boolean }} [options]
 */
export function show(root, params, { refresh = false } = {}) {
  // An- oder Abmelden in einem anderen Tab ändert hier nichts: Getippte Antworten bleiben stehen
  if (refresh && root.querySelector('.written-list')) return keepStudyPage(root, params.id);
  return showStudyPage(root, params.id, {
    mode: 'written',
    heading: 'Written part',
    missing: 'There are no written questions for',
    count: (content) => content.written.length,
    draw: (body, { written }) => {
      renderHtml(body, html`
        <p class="study-note">Answer in your own words, then compare with the model answer. Your answers stay on this page:
          StudyMate doesn't save or grade them. Questions and model answers were written by AI. No person has checked them yet.</p>
        <ol class="written-list">
          ${written.map((task, index) => html`
            <li class="question-card written-task">
              <h2 class="written-title"><span class="written-meta">Question ${index + 1} of ${written.length} · Objective ${task.objective}</span>
                <span class="written-prompt" lang="de">${task.prompt}</span></h2>
              <label class="field-label" for="${`answer-${index}`}">Your answer<span class="visually-hidden"> to question ${index + 1}</span></label>
              <textarea class="input written-answer" id="${`answer-${index}`}" rows="6" lang="de"></textarea>
              <button class="btn btn-secondary" type="button" aria-expanded="false" aria-controls="${`solution-${index}`}">Show model answer<span class="visually-hidden"> to question ${index + 1}</span></button>
              <div class="written-solution" id="${`solution-${index}`}" hidden>
                <h3 class="written-subtitle">Model answer</h3>
                <p class="written-model" lang="de">${task.modelAnswer}</p>
                <h3 class="written-subtitle">Check your answer</h3>
                <ul class="written-points">
                  ${task.keyPoints.map((point) => html`<li><label class="written-point"><input type="checkbox"><span lang="de">${point}</span></label></li>`)}
                </ul>
              </div>
            </li>`)}
        </ol>`);
      body.addEventListener('click', (event) => {
        const button = event.target instanceof Element ? event.target.closest('button[aria-controls]') : null;
        const solution = button && document.getElementById(button.getAttribute('aria-controls') ?? '');
        if (!button || !solution) return;
        solution.hidden = !solution.hidden;
        button.setAttribute('aria-expanded', String(!solution.hidden));
        const [text] = button.childNodes;
        text.textContent = solution.hidden ? 'Show model answer' : 'Hide model answer';
      });
    },
  });
}
