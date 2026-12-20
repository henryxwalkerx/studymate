// Startseite im Jack-Look: Jack stellt sich vor, darunter die Modulsuche, ein Laufband mit allen
// Modulen, die sich öffnen lassen, «About me», was StudyMate kann und wie es abläuft.
// Mit Session (Konto oder Gast) stehen unter der Suche die zuletzt geöffneten Module («My modules»).
// Alles, was hier steht, kann die App wirklich: Üben in Runden (auch pro Handlungsziel), Tipp und
// Erklärung, Wiederholung falscher Antworten, Fortschritt und Prüfungsdatum, Gast oder Konto.
// «Scan your own material» erscheint erst, wenn dieser Server Arbeitsblätter liest.
// Bilder: Jack ist eine erfundene Figur (mit KI erzeugt, Kittl); die Deko sind eigene SVGs in /img/.
import { moduleLabel, modulePath, parseModuleInput } from '../../../shared/modules.js';
import { html, renderHtml } from '../html.js';
import { icons } from '../icons.js';
import { fadeIn, fitText, magnet, marquee, revealText, stackCards } from '../motion.js';
import { navigate } from '../router.js';
import { formatDate } from './module.js';

export const title = 'StudyMate';

const MESSAGES = {
  empty: 'Enter a module number, for example M123.',
  invalid: 'That is not a module number. Enter one like M123.',
};

const ABOUT = 'I turn the learning objectives of your ICT modules into practice questions. Every question comes '
  + 'with a hint and an explanation, so you know why an answer is right. Wrong answers come back until they '
  + 'stick. Let\'s get you ready for your test together!';

const FEATURES = [
  { name: 'Practice rounds', text: 'Ten questions per round, built around the learning objectives of your module. Practice the whole module or one objective at a time.' },
  { name: 'Hints and explanations', text: 'Stuck? Ask for a hint. After every answer you see why it is right, and why the other options are not.' },
  { name: 'Smart repetition', text: 'Wrong answers come back at the end of the round. A question only counts as mastered when you get it right again in a later round.' },
  { name: 'Progress and test date', text: 'See how far you are in every learning objective and set your test date, so you know what is left before the exam.' },
  { name: 'Guest or account', text: 'Start right away as a guest, or sign in with your email and password so your progress follows you.' },
];

const STEPS = [
  { category: 'Step one', name: 'Find your module', action: 'Find a module', panels: ['M117', 'M319'], icon: icons.search },
  { category: 'Step two', name: 'Practice a round', action: 'Start practicing', panels: ['Hint', 'Why?'], icon: icons.check },
  { category: 'Step three', name: 'Make it stick', action: 'Pick your module', panels: ['Round 1', 'Round 2'], icon: icons.trend },
];

/** @param {number} index */
const number = (index) => String(index + 1).padStart(2, '0');

/** Absatz, der sich Zeichen für Zeichen aufdeckt; Screenreader lesen den Text am Stück. */
function revealParagraph() {
  const words = ABOUT.split(' ');
  return html`
    <p class="jack-about-text">
      <span class="visually-hidden">${ABOUT}</span>
      <span aria-hidden="true">${words.map((word, index) => html`<span class="reveal-word">${[...word].map((char) => html`<span class="reveal-char">${char}</span>`)}</span>${index < words.length - 1 ? ' ' : ''}`)}</span>
    </p>`;
}

/** @param {HTMLElement} root */
export function show(root) {
  const controller = new AbortController();
  renderHtml(root, html`
    <div class="jack">
      <section class="jack-hero" aria-labelledby="jack-title">
        <nav class="jack-nav" aria-label="On this page" data-fade data-fade-y="-20" data-fade-delay="0">
          <a href="#find">Modules</a>
          <a href="#about">About</a>
          <a href="#features">Features</a>
          <a href="#how">How</a>
        </nav>
        <div class="jack-title-wrap" data-fade data-fade-y="40" data-fade-delay="0.15">
          <h1 class="hero-heading jack-title" id="jack-title" tabindex="-1">Hi, I'm Jack</h1>
        </div>
        <div class="jack-portrait" data-fade data-fade-y="30" data-fade-delay="0.6">
          <img class="jack-portrait-img" src="/img/jack.webp" alt="" width="846" height="1091">
        </div>
        <div class="jack-hero-bottom">
          <p class="jack-tagline" data-fade data-fade-y="20" data-fade-delay="0.35">your study buddy for every ICT module, ready when your test is</p>
          <div data-fade data-fade-y="20" data-fade-delay="0.5">
            <a class="jack-cta" href="#find">Start practicing</a>
          </div>
        </div>
      </section>

      <section class="jack-find" id="find" aria-labelledby="find-title">
        <div class="jack-find-inner">
          <h2 class="hero-heading jack-section-title jack-find-title" id="find-title" data-fade data-fade-y="40">Your module</h2>
          <form class="module-search" role="search" aria-label="Module search" novalidate data-fade data-fade-y="20" data-fade-delay="0.1">
            <label class="jack-search-label" for="module-input">Which module are you learning?</label>
            <div class="search-row">
              <div class="search-field">
                ${icons.search}
                <input class="input search-input" id="module-input" name="module" type="text"
                  placeholder="e.g. M123, M117 or M319" autocomplete="off" autocapitalize="characters"
                  spellcheck="false" enterkeyhint="go" maxlength="20">
              </div>
              <button class="jack-cta jack-cta-button" type="submit">Look up</button>
            </div>
            <p class="search-message search-error" id="module-error" role="alert"></p>
          </form>
          <section class="my-modules" aria-labelledby="my-modules-title" hidden>
            <h3 class="panel-title" id="my-modules-title">My modules</h3>
            <ul class="my-module-list"></ul>
          </section>
        </div>
        <div class="marquee" aria-hidden="true" hidden>
          <div class="marquee-row"></div>
          <div class="marquee-row"></div>
        </div>
      </section>

      <section class="jack-about" id="about" aria-labelledby="about-title">
        <img class="jack-deco jack-deco-tl" src="/img/deco-moon.svg" alt="" data-fade data-fade-x="-80" data-fade-y="0" data-fade-delay="0.1" data-fade-duration="0.9">
        <img class="jack-deco jack-deco-bl" src="/img/deco-book.svg" alt="" data-fade data-fade-x="-80" data-fade-y="0" data-fade-delay="0.25" data-fade-duration="0.9">
        <img class="jack-deco jack-deco-tr" src="/img/deco-brick.svg" alt="" data-fade data-fade-x="80" data-fade-y="0" data-fade-delay="0.15" data-fade-duration="0.9">
        <img class="jack-deco jack-deco-br" src="/img/deco-bulb.svg" alt="" data-fade data-fade-x="80" data-fade-y="0" data-fade-delay="0.3" data-fade-duration="0.9">
        <div class="jack-about-inner">
          <div class="jack-about-block">
            <h2 class="hero-heading jack-section-title" id="about-title" data-fade data-fade-y="40">About me</h2>
            ${revealParagraph()}
          </div>
          <a class="jack-cta" href="#find">Start practicing</a>
        </div>
      </section>

      <section class="jack-features" id="features" aria-labelledby="features-title">
        <h2 class="jack-section-title jack-features-title" id="features-title">What I do</h2>
        <ol class="jack-feature-list">
          ${FEATURES.map((feature, index) => html`
            <li class="jack-feature" data-fade data-fade-delay="${String(index * 0.1)}">
              <span class="jack-number" aria-hidden="true">${number(index)}</span>
              <div class="jack-feature-body">
                <h3 class="jack-feature-name">${feature.name}</h3>
                <p class="jack-feature-text">${feature.text}</p>
              </div>
            </li>`)}
          <li class="jack-feature" data-feature="sheets" hidden>
            <span class="jack-number" aria-hidden="true">${number(FEATURES.length)}</span>
            <div class="jack-feature-body">
              <h3 class="jack-feature-name">Scan your own material</h3>
              <p class="jack-feature-text">Upload a worksheet and I read it, then write new questions from it.</p>
            </div>
          </li>
        </ol>
      </section>

      <section class="jack-how" id="how" aria-labelledby="how-title">
        <h2 class="hero-heading jack-section-title" id="how-title" data-fade data-fade-y="40">How it works</h2>
        <ol class="stack">
          ${STEPS.map((step, index) => html`
            <li class="stack-slot">
              <article class="stack-card" data-index="${String(index)}" aria-labelledby="step-${String(index)}">
                <div class="stack-head">
                  <span class="jack-number jack-number-light" aria-hidden="true">${number(index)}</span>
                  <div class="stack-name">
                    <p class="stack-category">${step.category}</p>
                    <h3 class="stack-title" id="step-${String(index)}">${step.name}</h3>
                  </div>
                  <a class="jack-ghost" href="#find">${step.action}</a>
                </div>
                <div class="stack-panels" aria-hidden="true">
                  <div class="stack-col">
                    <div class="stack-panel stack-panel-${String(index + 1)} stack-panel-small">${step.panels[0]}</div>
                    <div class="stack-panel stack-panel-${String(((index + 1) % 3) + 1)} stack-panel-medium">${step.panels[1]}</div>
                  </div>
                  <div class="stack-panel stack-panel-${String(((index + 2) % 3) + 1)} stack-panel-tall">${step.icon}</div>
                </div>
              </article>
            </li>`)}
        </ol>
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

  document.body.classList.add('jack-page');
  const stops = [
    () => document.body.classList.remove('jack-page'),
    fadeIn(root),
    fitText(/** @type {HTMLElement} */ (root.querySelector('.jack-title'))),
    magnet(/** @type {HTMLElement} */ (root.querySelector('.jack-portrait-img'))),
    revealText(/** @type {HTMLElement} */ (root.querySelector('.jack-about-text'))),
    stackCards(/** @type {HTMLElement} */ (root.querySelector('.stack'))),
  ];

  void showMyModules(root, controller.signal);
  void showFeatures(root, controller.signal);
  void showMarquee(root, controller.signal).then((stop) => {
    if (stop) stops.push(stop);
  });
  return () => {
    controller.abort();
    for (const stop of stops) stop();
  };
}

/**
 * Zeigt «Scan your own material», wenn der Server Arbeitsblätter liest.
 * @param {HTMLElement} root
 * @param {AbortSignal} signal
 */
async function showFeatures(root, signal) {
  try {
    const res = await fetch('/api/session', { cache: 'no-store', credentials: 'same-origin', signal });
    if (!res.ok) return;
    const session = /** @type {{ features?: { sheets?: boolean } }} */ (await res.json());
    const sheets = root.querySelector('[data-feature="sheets"]');
    if (sheets instanceof HTMLElement && session.features?.sheets) sheets.hidden = false;
  } catch {
    // Ohne Antwort bleibt der Punkt weg
  }
}

/**
 * Laufband mit allen Modulen, die sich öffnen lassen. Dreifach hintereinander, damit beim
 * Verschieben keine Lücke entsteht. Nur für die Maus: Tastatur und Screenreader nehmen die Suche.
 * @param {HTMLElement} root
 * @param {AbortSignal} signal
 * @returns {Promise<(() => void) | null>}
 */
async function showMarquee(root, signal) {
  try {
    const res = await fetch('/api/modules', { cache: 'no-store', credentials: 'same-origin', signal });
    if (!res.ok) return null;
    const { modules } = /** @type {{ modules: Array<{ number: string, title: string, language: string }> }} */ (await res.json());
    if (modules.length < 4 || signal.aborted) return null;
    const half = Math.ceil(modules.length / 2);
    const section = /** @type {HTMLElement} */ (root.querySelector('.marquee'));
    const rows = section.querySelectorAll('.marquee-row');
    [modules.slice(0, half), modules.slice(half)].forEach((list, index) => {
      renderHtml(/** @type {HTMLElement} */ (rows[index]), html`
        ${[...list, ...list, ...list].map((module) => html`
          <a class="marquee-tile" href="${modulePath(module.number)}" tabindex="-1">
            <span class="marquee-number">${moduleLabel(module.number)}</span>
            <span class="marquee-name" lang="${module.language}">${module.title}</span>
          </a>`)}
      `);
    });
    section.hidden = false;
    return marquee(section);
  } catch {
    // Ohne Liste bleibt das Laufband weg
    return null;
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
    const { modules } = /** @type {{ modules: Array<{ number: string, title: string | null, language: string, examDate: string | null }> }} */ (await res.json());
    if (modules.length === 0) return;
    const section = /** @type {HTMLElement} */ (root.querySelector('.my-modules'));
    renderHtml(/** @type {HTMLElement} */ (section.querySelector('.my-module-list')), html`
      ${modules.map((module) => html`
        <li>
          <a class="my-module" href="${modulePath(module.number)}">
            <span class="my-module-title">${moduleLabel(module.number)}${module.title ? html` - <span lang="${module.language}">${module.title}</span>` : ''}</span>
            ${module.examDate ? html`<span class="my-module-meta">Test on ${formatDate(module.examDate)}</span>` : ''}
          </a>
        </li>`)}
    `);
    section.hidden = false;
  } catch {
    // Ohne Liste bleibt die Startseite wie sie ist
  }
}
