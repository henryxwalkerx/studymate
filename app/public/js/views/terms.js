// Wichtigste Begriffe eines Moduls: oben Karteikarten zum Umdrehen und Sortieren, darunter die ganze
// Liste, alphabetisch. Feste Inhalte, keine KI beim Lernen.
import { mountFlashcards } from '../flashcards.js';
import { html, renderHtml } from '../html.js';
import { showStudyPage } from '../study-page.js';

export const title = 'Key terms';

/**
 * @param {HTMLElement} root
 * @param {Record<string, string>} params
 */
export function show(root, params) {
  return showStudyPage(root, params.id, {
    mode: 'terms',
    heading: 'Key terms',
    missing: 'There are no key terms for',
    count: (content) => content.terms.length,
    draw: (body, { terms }, { counter, progress, signal }) => {
      renderHtml(body, html`
        <div class="deck"></div>
        <section class="term-section" aria-labelledby="terms-title">
          <h2 class="section-title" id="terms-title">Terms in this module (${terms.length})</h2>
          <p class="study-note">Written by AI. No person has checked them yet. How you sort the cards stays on this page and isn't saved.</p>
          <dl class="term-list" lang="de">
            ${terms.map((item) => html`
              <div class="term">
                <dt class="term-name">${item.abbreviation ? html`<span class="chip term-short">${item.abbreviation}</span> ` : ''}<span>${item.term}</span></dt>
                <dd class="term-text">${item.explanation}</dd>
              </div>`)}
          </dl>
        </section>`);
      progress.hidden = false;
      mountFlashcards(/** @type {HTMLElement} */ (body.querySelector('.deck')), terms, {
        sort: true,
        signal,
        onPlace: (number, total, done) => {
          counter.textContent = number ? `${number} / ${total}` : '';
          progress.max = total;
          progress.value = done;
        },
      });
    },
  });
}
