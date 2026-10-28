/* =========================================================
   Lernfluss – Set-Seite: Lernen, Fortschritt und Begriffe
   ========================================================= */

import {
  STAGE_LABELS, $, $$, esc, plural, percent, formatPercent, formatDate, timeAgo, setUrl, draftKey,
  stageOf, stageCounts, icon, segBar, stageBadge, toast, confirmDialog, api,
} from '../core.js';

// Hinweis, wenn ein Filter keine Begriffe findet (Index = Stufe)
const FILTER_EMPTY = [
  'Keine neuen Begriffe – du hast schon alle geübt.',
  'Gerade keine Begriffe mit der Stufe „Vertraut“.',
  'Noch keine Begriffe beherrscht.',
];

export async function renderSet(ctx, id) {
  const set = await api.get(id);
  if (!ctx.isCurrent()) return;
  document.title = `${set.title} · Lernfluss`;

  const cards = set.cards || [];
  const counts = stageCounts(set);
  const hasProgress = counts.familiar + counts.mastered > 0;
  const description = (set.description || '').trim();

  const meta = [plural(cards.length, 'Begriff', 'Begriffe')];
  if (set.createdAt) meta.push(`Erstellt am ${formatDate(set.createdAt)}`);
  if (set.lastStudied) meta.push(`Zuletzt gelernt: ${timeAgo(Math.min(set.lastStudied, Date.now()))}`);

  ctx.app.innerHTML = `
    <section class="page page-narrow">
      <a class="back-link" href="#/">${icon('arrowLeft', 18)}Meine Lernsets</a>
      <header class="setpage-head setpage-anim" style="--i:0">
        <h1 class="page-title">${esc(set.title)}</h1>
        ${description ? `<p class="setpage-desc">${esc(description)}</p>` : ''}
        <p class="setpage-meta">${esc(meta.join(' · '))}</p>
      </header>
      ${modeCard(set, counts)}
      ${counts.total ? progressPanel(counts) : ''}
      <div class="setpage-actions setpage-anim" style="--i:3">
        <a class="btn btn-secondary" href="${esc(setUrl(set.id, 'edit'))}">${icon('edit', 18)}Bearbeiten</a>
        <button class="btn btn-ghost" type="button" data-action="reset" title="Fortschritt zurücksetzen"${hasProgress ? '' : ' disabled'}>${icon('reset', 18)}<span class="setpage-action-label">Fortschritt zurücksetzen</span></button>
        <button class="btn btn-ghost btn-ghost-danger setpage-delete" type="button" data-action="delete" title="Lernset löschen">${icon('trash', 18)}<span class="setpage-action-label">Löschen</span></button>
      </div>
      ${termSection(set, counts, hasProgress)}
    </section>`;

  const root = ctx.app.firstElementChild;
  bindFilter(root);

  const resetButton = $('[data-action="reset"]', root);
  resetButton.addEventListener('click', async () => {
    const ok = await confirmDialog({
      title: 'Fortschritt zurücksetzen?',
      text: 'Alle Begriffe beginnen wieder bei „Neu“, die Karten selbst bleiben erhalten. Das lässt sich nicht rückgängig machen.',
      confirmLabel: 'Zurücksetzen',
      danger: true,
    });
    if (!ok || !ctx.isCurrent()) return;
    resetButton.disabled = true;
    try {
      await api.update(set.id, { progress: {} });
    } catch (err) {
      toast(err.message, 'error');
      resetButton.disabled = false;
      return;
    }
    toast('Fortschritt zurückgesetzt', 'success');
    ctx.refresh();
  });

  const deleteButton = $('[data-action="delete"]', root);
  deleteButton.addEventListener('click', async () => {
    const ok = await confirmDialog({
      title: 'Lernset löschen?',
      text: `„${set.title}“ wird mit allen Karten und deinem Lernfortschritt endgültig gelöscht. Das lässt sich nicht rückgängig machen.`,
      confirmLabel: 'Löschen',
      danger: true,
    });
    if (!ok || !ctx.isCurrent()) return;
    deleteButton.disabled = true;
    try {
      await api.remove(set.id);
    } catch (err) {
      toast(err.message, 'error');
      deleteButton.disabled = false;
      return;
    }
    try {
      localStorage.removeItem(draftKey(set.id)); // ein liegengebliebener Editor-Entwurf ist jetzt wertlos
    } catch {
      // Speicher nicht verfügbar
    }
    toast('Lernset gelöscht', 'success');
    // replace: „Zurück“ soll nicht auf das gelöschte Set führen
    ctx.replace('#/');
  });
}

/** Große Kachel für den Lernmodus (wie Quizlets Lernmodus-Buttons). */
function modeCard(set, counts) {
  if (counts.total < 2) {
    return `
      <a class="setpage-mode is-disabled setpage-anim" style="--i:1" href="${esc(setUrl(set.id, 'edit'))}">
        <span class="setpage-mode-icon">${icon('learn', 28)}</span>
        <span class="setpage-mode-text">
          <span class="setpage-mode-title">Lernen</span>
          <span class="setpage-mode-sub">Füge mindestens 2 vollständige Karten hinzu</span>
        </span>
        <span class="setpage-mode-end">${icon('edit', 22)}</span>
      </a>`;
  }
  const allMastered = counts.mastered === counts.total;
  const label =
    allMastered ? 'Wiederholen'
    : counts.familiar + counts.mastered > 0 ? 'Weiterlernen'
    : 'Lernen';
  const sub = allMastered
    ? 'Alles noch einmal abfragen – dein Fortschritt bleibt erhalten'
    : 'Erst Multiple Choice, dann selbst schreiben';
  return `
    <a class="setpage-mode setpage-anim" style="--i:1" href="${esc(setUrl(set.id, allMastered ? 'review' : 'learn'))}">
      <span class="setpage-mode-icon">${icon('learn', 28)}</span>
      <span class="setpage-mode-text">
        <span class="setpage-mode-title">${label}</span>
        <span class="setpage-mode-sub">${sub}</span>
      </span>
      <span class="setpage-mode-end">${icon('arrowRight', 24)}</span>
    </a>`;
}

function progressPanel(counts) {
  const mastered = percent(counts.mastered, counts.total);
  const legend = [
    ['fresh', counts.fresh],
    ['familiar', counts.familiar],
    ['mastered', counts.mastered],
  ];
  return `
    <section class="panel setpage-progress setpage-anim" style="--i:2" aria-labelledby="setpage-progress-title">
      <div class="setpage-progress-head">
        <h2 class="setpage-progress-title" id="setpage-progress-title">Dein Fortschritt</h2>
        <span class="setpage-progress-value${mastered === 100 ? ' is-done' : ''}">${formatPercent(mastered)} beherrscht</span>
      </div>
      ${segBar(counts, 'seg-bar-lg')}
      <ul class="setpage-legend">
        ${legend.map(([key, n], stage) => `<li><span class="dot dot-${key}"></span>${STAGE_LABELS[stage]} <strong>${n}</strong></li>`).join('')}
      </ul>
    </section>`;
}

function termSection(set, counts, hasProgress) {
  const cards = set.cards || [];
  if (!cards.length) {
    return `
      <section class="setpage-terms setpage-anim" style="--i:4">
        <h2 class="section-title">Begriffe in diesem Set (0)</h2>
        <div class="setpage-empty">
          <p>Dieses Lernset hat noch keine Karten.</p>
          <a class="btn btn-primary" href="${esc(setUrl(set.id, 'edit'))}">${icon('plus', 18)}Karten hinzufügen</a>
        </div>
      </section>`;
  }

  const filters = [['all', 'Alle'], ...STAGE_LABELS.map((label, stage) => [String(stage), label])];
  return `
    <section class="setpage-terms setpage-anim" style="--i:4">
      <div class="setpage-terms-head">
        <h2 class="section-title">Begriffe in diesem Set (${cards.length})</h2>
        ${hasProgress ? `
          <div class="segmented setpage-filter" role="radiogroup" aria-label="Begriffe filtern">
            ${filters.map(([value, label], i) => `<label><input type="radio" name="setpage-filter" value="${value}"${i ? '' : ' checked'}><span>${label}</span></label>`).join('')}
          </div>` : ''}
      </div>
      <ol class="setpage-list">${cards.map((card) => termRow(card, set.progress)).join('')}</ol>
      <p class="setpage-filter-empty" role="status" hidden></p>
    </section>`;
}

function termRow(card, progress) {
  const term = card.term.trim();
  const definition = card.definition.trim();
  const complete = Boolean(term && definition);
  const stage = stageOf(progress, card.id);
  return `
    <li class="setpage-row" data-stage="${complete ? stage : ''}">
      <div class="setpage-term">${term ? esc(term) : '<span class="setpage-missing">Kein Begriff</span>'}</div>
      <div class="setpage-def">${definition ? esc(definition) : '<span class="setpage-missing">Keine Definition</span>'}</div>
      <div class="setpage-badge">${complete ? stageBadge(stage) : '<span class="setpage-incomplete">Unvollständig</span>'}</div>
    </li>`;
}

/** Filter „Alle / Neu / Vertraut / Beherrscht“ über der Begriffsliste. */
function bindFilter(root) {
  const filter = $('.setpage-filter', root);
  if (!filter) return;
  const rows = $$('.setpage-row', root);
  const empty = $('.setpage-filter-empty', root);

  filter.addEventListener('change', (e) => {
    const value = e.target.value;
    let visible = 0;
    for (const row of rows) {
      row.hidden = value !== 'all' && row.dataset.stage !== value;
      if (!row.hidden) visible++;
    }
    empty.hidden = visible > 0;
    empty.textContent = visible ? '' : FILTER_EMPTY[value] ?? '';
  });
}
