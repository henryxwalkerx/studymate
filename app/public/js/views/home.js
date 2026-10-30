// Startseite: Modulnummer eingeben, dann geht es zum Modul. Mit Session (Konto oder Gast)
// stehen darunter die zuletzt geöffneten Module («My modules»).
// Texte wörtlich aus dem Prototyp, ausser sie würden etwas Falsches behaupten:
// «Free for every learner», «… in seconds» und «Popular» fehlen, weil sie (noch) nicht stimmen.
// Die Karten «Built around your module» und «Study on the way» erscheinen nur, wenn dieser Server
// wirklich Übungen schreibt (Key, Zustimmung, KI nicht ausgeschaltet); «Scan your own material»
// erst, wenn er auch Arbeitsblätter liest. Der Knopf heisst «Look up» statt «Generate».
import { moduleLabel, modulePath, parseModuleInput } from '../../../shared/modules.js';
import { html, renderHtml } from '../html.js';
import { icons } from '../icons.js';
import { navigate } from '../router.js';
import { formatDate } from './module.js';

export const title = 'StudyMate';

const MESSAGES = {
  empty: 'Enter a module number, for example M123.',
  invalid: 'That is not a module number. Enter one like M123.',
};

/** @param {HTMLElement} root */
export function show(root) {
  const controller = new AbortController();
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
                spellcheck="false" enterkeyhint="go" maxlength="20">
            </div>
            <button class="btn btn-primary" type="submit">Look up</button>
          </div>
          <p class="search-message search-error" id="module-error" role="alert"></p>
        </form>
      </div>
      <section class="feature-cards" aria-labelledby="features-title" hidden>
        <h2 class="visually-hidden" id="features-title">What StudyMate does</h2>
        <ul class="feature-list">
          <li class="feature-card"><h3 class="feature-title">Built around your module</h3>
            <p>Exercises follow the official learning objectives, not random internet questions.</p></li>
          <li class="feature-card" data-feature="sheets" hidden><h3 class="feature-title">Scan your own material</h3>
            <p>Upload a worksheet and StudyMate reads it, then writes new questions from it.</p></li>
          <li class="feature-card"><h3 class="feature-title">Study on the way</h3>
            <p>Ten minutes on the train is enough for a full round of questions.</p></li>
        </ul>
      </section>
      <section class="my-modules" aria-labelledby="my-modules-title" hidden>
        <h2 class="panel-title" id="my-modules-title">My modules</h2>
        <ul class="my-module-list"></ul>
      </section>
    </div>
  `);

  const form = /** @type {HTMLFormElement} */ (root.querySelector('.module-search'));
  const input = /** @type {HTMLInputElement} */ (root.querySelector('#module-input'));
  const error = /** @type {HTMLElement} */ (root.querySelector('#module-error'));

  const clearError = () => {
    error.textContent = '';
    input.removeAttribute('aria-invalid');
    input.removeAttribute('aria-describedby');
  };

  form.addEventListener('submit', (event) => {
    event.preventDefault();
    clearError();
    const id = parseModuleInput(input.value);
    if (!id) {
      error.textContent = input.value.trim() === '' ? MESSAGES.empty : MESSAGES.invalid;
      input.setAttribute('aria-invalid', 'true');
      input.setAttribute('aria-describedby', 'module-error');
      input.focus();
      return;
    }
    navigate(modulePath(id));
  });

  input.addEventListener('input', () => {
    if (error.textContent) clearError();
  });

  void showMyModules(root, controller.signal);
  void showFeatures(root, controller.signal);
  return () => controller.abort();
}

/**
 * Zeigt die Karten, wenn der Server Übungen schreibt.
 * @param {HTMLElement} root
 * @param {AbortSignal} signal
 */
async function showFeatures(root, signal) {
  try {
    const res = await fetch('/api/session', { cache: 'no-store', credentials: 'same-origin', signal });
    if (!res.ok) return;
    const session = /** @type {{ features?: { exercises?: boolean, sheets?: boolean } }} */ (await res.json());
    const section = root.querySelector('.feature-cards');
    if (section instanceof HTMLElement && session.features?.exercises) section.hidden = false;
    const sheets = root.querySelector('[data-feature="sheets"]');
    if (sheets instanceof HTMLElement && session.features?.sheets) sheets.hidden = false;
  } catch {
    // Ohne Antwort bleiben die Karten weg
  }
}

/**
 * Zeigt «My modules», falls es welche gibt.
 * @param {HTMLElement} root
 * @param {AbortSignal} signal
 */
async function showMyModules(root, signal) {
  try {
    const res = await fetch('/api/my-modules', { cache: 'no-store', credentials: 'same-origin', signal });
    if (!res.ok) return;
    const { modules } = /** @type {{ modules: Array<{ number: string, title: string | null, examDate: string | null }> }} */ (await res.json());
    if (modules.length === 0) return;
    const section = /** @type {HTMLElement} */ (root.querySelector('.my-modules'));
    renderHtml(/** @type {HTMLElement} */ (section.querySelector('.my-module-list')), html`
      ${modules.map((module) => html`
        <li>
          <a class="my-module" href="${modulePath(module.number)}">
            <span class="my-module-title">${moduleLabel(module.number)}${module.title ? html` - <span lang="de">${module.title}</span>` : ''}</span>
            ${module.examDate ? html`<span class="my-module-meta">Test on ${formatDate(module.examDate)}</span>` : ''}
          </a>
        </li>`)}
    `);
    section.hidden = false;
  } catch {
    // Ohne Liste bleibt die Startseite wie sie ist
  }
}
