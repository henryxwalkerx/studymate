// Karteikarten aus den Begriffen eines Moduls. Zwei Arten:
// - browse (Modulseite): umdrehen, vor und zurück, mischen
// - sort (Seite «Key terms»): umdrehen und sortieren in «Still learning» und «Know»; danach nur
//   die offenen nochmals. Der Stand bleibt auf der Seite und wird nicht gespeichert (das steht dort).
// Tasten in der Nähe der Karte: Leertaste dreht um, Pfeil links/rechts blättert bzw. sortiert.
import { html, renderHtml } from './html.js';
import { icons } from './icons.js';
import { flip, flyOut, slideIn } from './study-motion.js';

/** @typedef {{ key: string, term: string, language: string, abbreviation: string | null, explanation: string }} Term */

/** @template T @param {T[]} items @returns {T[]} neue, gemischte Liste */
function shuffled(items) {
  const result = [...items];
  for (let i = result.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [result[i], result[j]] = [result[j], result[i]];
  }
  return result;
}

/**
 * @param {HTMLElement} root leeres Element
 * @param {Term[]} terms mindestens einer
 * @param {object} options
 * @param {boolean} options.sort
 * @param {AbortSignal} options.signal endet mit der Seite
 * @param {(number: number, total: number, done: number) => void} [options.onPlace] Stand für den Seitenkopf; number 0: Auswertung
 */
export function mountFlashcards(root, terms, { sort, signal, onPlace }) {
  let cards = terms;
  let index = 0;
  let flipped = false;
  let isShuffled = false;
  /** Sortiert, in Reihenfolge: true = gewusst @type {boolean[]} */
  let known = [];
  /** Zählt jeden Kartenwechsel: Eine laufende Drehung darf die nächste Karte nicht überschreiben */
  let turn = 0;

  const knownCount = () => known.filter(Boolean).length;

  const drawDeck = () => {
    renderHtml(root, html`
      <div class="flashcards">
        ${sort ? html`
          <div class="tally">
            <p class="tally-item tally-learning"><span class="tally-count" data-count="learning">0</span> Still learning</p>
            <p class="tally-item tally-known">Know <span class="tally-count" data-count="known">0</span></p>
          </div>` : ''}
        <div class="flashcard-stage">
          <button class="flashcard" type="button">
            <span class="flashcard-side"></span>
            <span class="flashcard-text"></span>
            <span class="flashcard-keys" aria-hidden="true"><b>Shortcut</b> <span class="flashcard-tip"></span></span>
          </button>
        </div>
        <p class="visually-hidden flashcard-status" role="status"></p>
        <div class="deck-controls">
          ${sort
            ? html`<button class="btn deck-btn deck-undo" type="button" data-action="undo">${icons.undo}<span class="visually-hidden">Undo last card</span></button>`
            : html`<span class="deck-side"></span>`}
          <div class="deck-middle">
            ${sort ? html`
              <button class="btn deck-btn deck-wide deck-no" type="button" data-action="learning">${icons.cross}<span class="visually-hidden">Still learning</span></button>
              <button class="btn deck-btn deck-wide deck-yes" type="button" data-action="known">${icons.check}<span class="visually-hidden">Know</span></button>` : html`
              <button class="btn deck-btn deck-wide" type="button" data-action="previous">${icons.left}<span class="visually-hidden">Previous card</span></button>
              <p class="deck-place"></p>
              <button class="btn deck-btn deck-wide" type="button" data-action="next">${icons.right}<span class="visually-hidden">Next card</span></button>`}
          </div>
          <button class="btn deck-btn" type="button" data-action="shuffle" aria-pressed="${String(isShuffled)}">${icons.shuffle}<span class="visually-hidden">Shuffle cards</span></button>
        </div>
      </div>`);
  };

  const find = (/** @type {string} */ selector) => /** @type {HTMLElement | null} */ (root.querySelector(selector));

  /** Seite der aktuellen Karte zeigen. @param {{ announce?: boolean }} [options] */
  const drawSide = ({ announce = false } = {}) => {
    const card = find('.flashcard');
    const text = find('.flashcard-text');
    if (!card || !text) return;
    const item = cards[index];
    card.classList.toggle('is-flipped', flipped);
    text.lang = item.language;
    text.classList.toggle('is-long', flipped && item.explanation.length > 160);
    const side = /** @type {HTMLElement} */ (find('.flashcard-side'));
    side.textContent = flipped ? 'Explanation' : 'Term';
    const abbreviation = item.abbreviation ? html`<span class="flashcard-short">${item.abbreviation}</span> ` : '';
    renderHtml(text, flipped ? html`${item.explanation}` : html`${abbreviation}<span>${item.term}</span>`);
    renderHtml(/** @type {HTMLElement} */ (find('.flashcard-tip')), flipped
      ? (sort ? html`Press <kbd>←</kbd> if you're still learning it, <kbd>→</kbd> if you know it` : html`Press <kbd>←</kbd> or <kbd>→</kbd> to change the card`)
      : html`Press <kbd>Space</kbd> or click the card to flip it`);
    // Der Fokus bleibt auf der Karte: Ohne Ansage merkt ein Screenreader den Wechsel nicht überall
    if (announce) {
      renderHtml(/** @type {HTMLElement} */ (find('.flashcard-status')),
        html`${side.textContent}: <span lang="${item.language}">${flipped ? item.explanation : [item.abbreviation, item.term].filter(Boolean).join(', ')}</span>`);
    }
  };

  const drawPlace = () => {
    const total = cards.length;
    onPlace?.(index + 1, total, known.length);
    const place = find('.deck-place');
    if (place) renderHtml(place, html`<span class="visually-hidden">Card </span>${index + 1} / ${total}`);
    /** aria-disabled statt disabled: Der Fokus bleibt auf dem Knopf @param {string} action @param {boolean} off */
    const setOff = (action, off) => find(`[data-action="${action}"]`)?.setAttribute('aria-disabled', String(off));
    setOff('previous', index === 0);
    setOff('next', index === total - 1);
    setOff('undo', known.length === 0);
    const learning = find('[data-count="learning"]');
    const right = find('[data-count="known"]');
    if (learning) learning.textContent = String(known.length - knownCount());
    if (right) right.textContent = String(knownCount());
  };

  /** @param {Term[]} next */
  const start = (next) => {
    turn++;
    cards = next;
    index = 0;
    flipped = false;
    known = [];
    drawDeck();
    drawSide();
    drawPlace();
  };

  const turnOver = () => {
    const card = find('.flashcard');
    if (!card) return;
    const mine = ++turn;
    void flip(card, () => {
      if (mine !== turn || signal.aborted) return;
      flipped = !flipped;
      drawSide({ announce: true });
    });
  };

  /** @param {1 | -1} step */
  const browse = (step) => {
    const target = index + step;
    if (target < 0 || target >= cards.length) return;
    turn++;
    index = target;
    flipped = false;
    drawSide({ announce: true });
    drawPlace();
    const card = find('.flashcard');
    if (card) void slideIn(card, step);
  };

  /** @param {boolean} knows */
  const sortCard = (knows) => {
    const stage = find('.flashcard-stage');
    if (!stage) return;
    turn++;
    known.push(knows);
    // Die sortierte Karte fliegt als Kopie weg, darunter liegt schon die nächste
    const ghost = document.createElement('div');
    ghost.className = `flashcard-ghost ${knows ? 'is-known' : 'is-learning'}`;
    ghost.setAttribute('aria-hidden', 'true');
    ghost.textContent = knows ? 'Know' : 'Still learning';
    if (known.length === cards.length) {
      stage.append(ghost);
      void flyOut(ghost, knows ? 1 : -1).then(() => {
        if (!signal.aborted) drawEnd();
      });
      return;
    }
    index++;
    flipped = false;
    const card = find('.flashcard');
    const hadFocus = document.activeElement === card;
    drawSide({ announce: hadFocus });
    drawPlace();
    // Fokus auf die neue Karte: Leertaste dreht sie um, statt nochmals zu sortieren
    card?.focus({ preventScroll: true });
    stage.append(ghost);
    void flyOut(ghost, knows ? 1 : -1).then(() => ghost.remove());
  };

  const undo = () => {
    if (known.length === 0) return;
    turn++;
    known.pop();
    index = known.length;
    flipped = false;
    drawSide({ announce: true });
    drawPlace();
    const card = find('.flashcard');
    if (card) void slideIn(card, -1);
  };

  const drawEnd = () => {
    const open = cards.filter((_, i) => !known[i]);
    const count = knownCount();
    onPlace?.(0, cards.length, cards.length);
    renderHtml(root, html`
      <section class="flashcards deck-end" aria-labelledby="deck-end-title">
        <h2 class="deck-end-title" id="deck-end-title" tabindex="-1">${open.length === 0 ? 'You know every card.' : 'All cards sorted.'}</h2>
        <dl class="deck-result">
          <div class="deck-result-row tally-known"><dt>Know</dt><dd class="tally-count">${count}</dd></div>
          <div class="deck-result-row tally-learning"><dt>Still learning</dt><dd class="tally-count">${open.length}</dd></div>
        </dl>
        <div class="practice-actions">
          ${open.length ? html`<button class="btn btn-primary btn-lg" type="button" data-action="review">${open.length === 1 ? 'Review 1 card' : `Review ${open.length} cards`}</button>` : ''}
          <button class="btn ${open.length ? 'btn-secondary' : 'btn-primary'} btn-lg" type="button" data-action="restart">Restart flashcards</button>
        </div>
      </section>`);
    find('#deck-end-title')?.focus({ preventScroll: true });
    find('[data-action="review"]')?.addEventListener('click', () => {
      start(open);
      find('.flashcard')?.focus({ preventScroll: true });
    });
  };

  const order = () => (isShuffled ? shuffled(terms) : terms);

  root.addEventListener('click', (event) => {
    const button = event.target instanceof Element ? event.target.closest('button') : null;
    if (!button || button.getAttribute('aria-disabled') === 'true') return;
    // Alle Karten sortiert: Bis die letzte weggeflogen ist, gibt es nichts mehr zu tun
    const finished = known.length === cards.length;
    const { action } = button.dataset;
    if (action === 'restart') {
      start(order());
      find('.flashcard')?.focus({ preventScroll: true });
    } else if (finished) {
      return;
    } else if (button.classList.contains('flashcard')) turnOver();
    else if (action === 'previous') browse(-1);
    else if (action === 'next') browse(1);
    else if (action === 'learning') sortCard(false);
    else if (action === 'known') sortCard(true);
    else if (action === 'undo') undo();
    else if (action === 'shuffle') {
      isShuffled = !isShuffled;
      start(order());
      find('[data-action="shuffle"]')?.focus({ preventScroll: true });
    }
  }, { signal });

  // Auf der eigenen Seite gelten die Tasten überall, auf der Modulseite nur in den Karten
  (sort ? document : root).addEventListener('keydown', (input) => {
    const event = /** @type {KeyboardEvent} */ (input);
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || known.length === cards.length) return;
    const target = event.target instanceof Element ? event.target : null;
    if (!find('.flashcard') || target?.closest('details, input, textarea, select')) return;
    if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
      event.preventDefault();
      const right = event.key === 'ArrowRight';
      if (sort) sortCard(right);
      else browse(right ? 1 : -1);
    } else if (event.key === ' ' && !target?.closest('button, a')) {
      event.preventDefault();
      turnOver();
    }
  }, { signal });

  start(order());
}
