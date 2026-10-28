/* =========================================================
   Lernfluss – Übersicht „Meine Lernsets“
   ========================================================= */

import { $, $$, esc, uid, plural, percent, formatPercent, timeAgo, setUrl, stageCounts, icon, segBar, toast, api } from '../core.js';

// Suchfeld erst, wenn es sich lohnt
const SEARCH_MIN_SETS = 5;

const SAMPLE_CARDS = [
  ['Frankreich', 'Paris'],
  ['Italien', 'Rom'],
  ['Spanien', 'Madrid'],
  ['Portugal', 'Lissabon'],
  ['Polen', 'Warschau'],
  ['Österreich', 'Wien'],
  ['Schweiz', 'Bern'],
  ['Niederlande', 'Amsterdam'],
  ['Belgien', 'Brüssel'],
  ['Schweden', 'Stockholm'],
  ['Norwegen', 'Oslo'],
  ['Dänemark', 'Kopenhagen'],
  ['Griechenland', 'Athen'],
  ['Ungarn', 'Budapest'],
  ['Tschechien', 'Prag'],
];

const sampleSet = () => ({
  title: 'Hauptstädte Europas',
  description: 'Beispielset – du kannst es jederzeit bearbeiten oder löschen.',
  cards: SAMPLE_CARDS.map(([term, definition]) => ({ id: uid(), term, definition })),
});

/** Zuletzt benutzt = gelernt oder bearbeitet, je nachdem was jünger ist. */
const lastUsed = (set) => Math.max(set.lastStudied || 0, set.updatedAt || 0);

/** Kleinschreibung ohne Akzente, damit die Suche großzügig trifft. */
const normalize = (text) => text.toLocaleLowerCase('de').normalize('NFD').replace(/\p{M}/gu, '');

// Illustration: gestapelte Lernkarten (Farben über Tokens → funktioniert auch dunkel)
const HERO_ART = `
  <svg class="home-hero-art" viewBox="0 0 326 220" width="326" height="220" aria-hidden="true">
    <circle cx="163" cy="112" r="96" style="fill:var(--primary-soft)"/>
    <path d="M52 52q0 12 12 12q-12 0-12 12q0-12-12-12q12 0 12-12z" style="fill:var(--amber)"/>
    <path d="M281 142q0 9 9 9q-9 0-9 9q0-9-9-9q9 0 9-9z" style="fill:var(--primary)"/>
    <circle cx="268" cy="44" r="6" style="fill:var(--success)"/>
    <circle cx="58" cy="168" r="5" style="fill:var(--hover-line)"/>
    <rect x="88" y="58" width="150" height="100" rx="14" transform="rotate(-10 163 108)" style="fill:var(--primary)" opacity="0.4"/>
    <rect x="88" y="62" width="150" height="100" rx="14" transform="rotate(6 163 112)" style="fill:var(--primary)"/>
    <rect x="88" y="72" width="150" height="100" rx="14" style="fill:var(--border)" opacity="0.6"/>
    <rect x="88" y="66" width="150" height="100" rx="14" style="fill:var(--surface)"/>
    <rect x="106" y="84" width="66" height="10" rx="5" style="fill:var(--text-strong)"/>
    <rect x="106" y="106" width="114" height="20" rx="7" style="fill:var(--success-soft);stroke:var(--success)" stroke-width="2"/>
    <rect x="116" y="114" width="54" height="5" rx="2.5" style="fill:var(--success)"/>
    <rect x="106" y="134" width="114" height="20" rx="7" style="fill:none;stroke:var(--border)" stroke-width="2"/>
    <rect x="116" y="142" width="70" height="5" rx="2.5" style="fill:var(--border)"/>
    <circle cx="236" cy="68" r="18" style="fill:var(--success)"/>
    <path d="m227.5 68.5 6 6 11-12" fill="none" stroke="#fff" stroke-width="4" stroke-linecap="round" stroke-linejoin="round"/>
  </svg>`;

export async function renderHome(ctx) {
  document.title = 'Meine Lernsets · Lernfluss';
  const sets = await api.list();
  if (!ctx.isCurrent()) return;

  if (!sets.length) {
    renderWelcome(ctx);
    return;
  }

  sets.sort((a, b) => lastUsed(b) - lastUsed(a));
  const cardTotal = sets.reduce((sum, set) => sum + (set.cards?.length || 0), 0);
  const withSearch = sets.length >= SEARCH_MIN_SETS;

  ctx.app.innerHTML = `
    <section class="page">
      <header class="page-head">
        <div>
          <h1 class="page-title">Meine Lernsets</h1>
          <p class="page-subtitle">${plural(sets.length, 'Lernset', 'Lernsets')} · ${plural(cardTotal, 'Begriff', 'Begriffe')}</p>
        </div>
        <a class="btn btn-primary" href="#/new">${icon('plus', 18)}Neues Lernset</a>
      </header>
      ${withSearch ? `
        <div class="home-toolbar">
          <label class="home-search">
            ${icon('search', 18)}
            <input class="input" type="search" placeholder="Lernsets durchsuchen …" aria-label="Lernsets durchsuchen" autocomplete="off" spellcheck="false">
          </label>
        </div>` : ''}
      <ul class="home-grid">${sets.map(setCard).join('')}</ul>
      ${withSearch ? `
        <div class="empty-state home-no-results" role="status" hidden>
          <div class="empty-icon">${icon('search', 28)}</div>
          <p>Keine Lernsets gefunden.</p>
          <button class="link-btn" type="button" data-clear-search>Suche zurücksetzen</button>
        </div>` : ''}
    </section>`;

  if (withSearch) bindSearch(ctx.app.firstElementChild);
}

function setCard(set, index) {
  const cardCount = set.cards?.length || 0;
  const counts = stageCounts(set);
  const done = counts.total > 0 && counts.mastered === counts.total;
  const mastery = cardCount
    ? `${done ? icon('check', 16) : ''}${formatPercent(percent(counts.mastered, counts.total))} beherrscht`
    : 'Noch keine Karten';
  const description = (set.description || '').trim();
  const ago = set.lastStudied ? timeAgo(Math.min(set.lastStudied, Date.now())) : '';
  const studied = ago ? `${ago[0].toUpperCase()}${ago.slice(1)} gelernt` : 'Noch nicht gelernt'; // „Gestern gelernt“

  return `
    <li class="home-item" data-search="${esc(normalize(`${set.title} ${description}`))}">
      <a class="home-card" href="${esc(setUrl(set.id))}" style="--i:${Math.min(index, 12)}">
        <h2 class="home-card-title">${esc(set.title)}</h2>
        <span class="pill home-card-count">${plural(cardCount, 'Begriff', 'Begriffe')}</span>
        ${description ? `<p class="home-card-desc">${esc(description)}</p>` : ''}
        <div class="home-card-foot">
          ${segBar(counts)}
          <div class="home-card-stats">
            <span class="home-card-mastery${done ? ' is-done' : ''}${cardCount ? '' : ' is-empty'}">${mastery}</span>
            <span>${esc(studied)}</span>
          </div>
        </div>
      </a>
    </li>`;
}

/** Live-Suche über Titel und Beschreibung (alle Wörter müssen vorkommen). */
function bindSearch(root) {
  const input = $('.home-search input', root);
  const items = $$('.home-item', root);
  const noResults = $('.home-no-results', root);

  const filter = () => {
    const words = normalize(input.value).split(/\s+/).filter(Boolean);
    let visible = 0;
    for (const item of items) {
      item.hidden = !words.every((word) => item.dataset.search.includes(word));
      if (!item.hidden) visible++;
    }
    noResults.hidden = visible > 0;
  };
  const clear = () => {
    input.value = '';
    filter();
  };

  input.addEventListener('input', filter);
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && input.value) {
      e.preventDefault();
      clear();
    }
  });
  $('[data-clear-search]', root).addEventListener('click', () => {
    clear();
    input.focus();
  });
}

// ---------- Noch keine Lernsets ----------

function renderWelcome(ctx) {
  ctx.app.innerHTML = `
    <section class="page">
      <div class="empty-state home-hero">
        ${HERO_ART}
        <h1 class="page-title">Willkommen bei Lernfluss!</h1>
        <p class="home-hero-text">Lege eigene Lernsets mit Begriffen und Definitionen an und lerne sie im Lernmodus: Zuerst wählst du die richtige Antwort per Multiple Choice, danach schreibst du die Lösung selbst – so lange, bis du alles beherrschst.</p>
        <div class="home-hero-actions">
          <a class="btn btn-primary btn-lg" href="#/new">${icon('plus', 20)}Lernset erstellen</a>
          <button class="btn btn-secondary btn-lg" type="button" data-sample>${icon('zap', 20)}Beispielset ausprobieren</button>
        </div>
      </div>
      <ol class="home-steps">
        <li class="home-step" style="--i:0">
          <span class="home-step-num">1</span>
          <div><h2>Lernset anlegen</h2><p>Trage Begriffe und ihre Definitionen ein.</p></div>
        </li>
        <li class="home-step" style="--i:1">
          <span class="home-step-num">2</span>
          <div><h2>Multiple Choice</h2><p>Wähle die richtige Antwort aus mehreren Möglichkeiten.</p></div>
        </li>
        <li class="home-step" style="--i:2">
          <span class="home-step-num">3</span>
          <div><h2>Selbst schreiben</h2><p>Tippe die Lösung selbst ein, bis du sie sicher beherrschst.</p></div>
        </li>
      </ol>
    </section>`;

  const button = $('[data-sample]', ctx.app.firstElementChild);
  button.addEventListener('click', async () => {
    button.disabled = true;
    try {
      const set = await api.create(sampleSet());
      if (!ctx.isCurrent()) return;
      location.hash = setUrl(set.id);
    } catch (err) {
      toast(err.message, 'error');
      button.disabled = false;
    }
  });
}
