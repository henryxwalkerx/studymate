// Wichtigste Begriffe eines Moduls mit Abkürzungen: feste Inhalte, alphabetisch.
import { html, renderHtml } from '../html.js';
import { showStudyPage } from '../study-page.js';

export const title = 'Key terms';

/**
 * @param {HTMLElement} root
 * @param {Record<string, string>} params
 */
export function show(root, params) {
  return showStudyPage(root, params.id, {
    heading: 'Key terms',
    missing: 'There are no key terms for',
    count: (content) => content.terms.length,
    draw: (body, { terms }) => renderHtml(body, html`
      <p class="module-note">The most important terms and their abbreviations. Written by AI. No person has checked them yet.</p>
      <dl class="term-list" lang="de">
        ${terms.map((item) => html`
          <div class="term">
            <dt class="term-name">${item.abbreviation ? html`<span class="chip term-short">${item.abbreviation}</span> ` : ''}<span>${item.term}</span></dt>
            <dd class="term-text">${item.explanation}</dd>
          </div>`)}
      </dl>`),
  });
}
