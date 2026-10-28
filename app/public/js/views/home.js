// Startseite: Modulnummer eingeben. Das Nachschlagen ist noch nicht angeschlossen,
// deshalb sagt die Seite das ehrlich, statt ein Ergebnis vorzutäuschen.
// Texte wörtlich aus dem Prototyp, ausser sie würden etwas Falsches behaupten:
// «Free for every learner», «… in seconds», «Popular» und die drei Karten fehlen,
// bis es die Funktionen dahinter gibt.
import { moduleLabel, parseModuleInput } from '../../../shared/modules.js';
import { html, renderHtml } from '../html.js';
import { icons } from '../icons.js';

export const title = 'StudyMate';

const MESSAGES = {
  empty: 'Enter a module number, for example M123.',
  invalid: 'That is not a module number. Enter one like M123.',
};

/** @param {HTMLElement} root */
export function show(root) {
  renderHtml(root, html`
    <div class="page">
      <div class="hero">
        <h1 class="display-title" tabindex="-1">Learn smarter for your IT modules.</h1>
        <form class="module-search" role="search" aria-label="Module search" novalidate>
          <label class="visually-hidden" for="module-input">Module number</label>
          <div class="search-row">
            <div class="search-field">
              ${icons.search}
              <input class="input search-input" id="module-input" name="module" type="text"
                placeholder="e.g. M123, M117 or M319" autocomplete="off" autocapitalize="characters"
                spellcheck="false" enterkeyhint="go">
            </div>
            <button class="btn btn-primary" type="submit">Generate</button>
          </div>
          <p class="search-message search-error" id="module-error" role="alert"></p>
          <p class="search-message search-status" id="module-status" role="status"></p>
        </form>
      </div>
    </div>
  `);

  const form = /** @type {HTMLFormElement} */ (root.querySelector('.module-search'));
  const input = /** @type {HTMLInputElement} */ (root.querySelector('#module-input'));
  const error = /** @type {HTMLElement} */ (root.querySelector('#module-error'));
  const status = /** @type {HTMLElement} */ (root.querySelector('#module-status'));

  const clearMessages = () => {
    error.textContent = '';
    status.textContent = '';
    input.removeAttribute('aria-invalid');
    input.removeAttribute('aria-describedby');
  };

  form.addEventListener('submit', (event) => {
    event.preventDefault();
    clearMessages();
    const id = parseModuleInput(input.value);
    if (!id) {
      error.textContent = input.value.trim() === '' ? MESSAGES.empty : MESSAGES.invalid;
      input.setAttribute('aria-invalid', 'true');
      input.setAttribute('aria-describedby', 'module-error');
      input.focus();
      return;
    }
    status.textContent = `${moduleLabel(id)} is a valid module number. Looking up modules isn't connected yet.`;
  });

  input.addEventListener('input', () => {
    if (error.textContent || status.textContent) clearMessages();
  });
}
