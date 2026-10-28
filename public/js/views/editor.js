/* =========================================================
   Lernfluss – Editor: Lernset erstellen und bearbeiten
   inkl. Import (Quizlet-Export, Excel, Google Sheets, Text)
   ========================================================= */

import { $, $$, esc, uid, setUrl, draftKey, autoGrow, icon, toast, openDialog, confirmDialog, api } from '../core.js';

const START_ROWS = 3;
const MIN_CARDS = 2;
const MAX_CARDS = 10000;
const MAX_FIELD = 10000;
const PREVIEW_LIMIT = 100;
const DRAFT_DELAY = 500;

// ---------- Import: Text in Karten zerlegen ----------

const TERM_SEPARATORS = { tab: '\t', semicolon: ';', comma: ',', colon: ':' };
const CARD_SEPARATORS = { newline: '\n', semicolon: ';' };
const SPACED_DASH = /[ \t ]+[-–—][ \t ]+/;
const ANY_DASH = /[-–—]/;
const BLANK_LINES = /^[ \t\u00a0]+$/gm;
const LEADING_BREAKS = /^(?:[ \t\u00a0]*\n)+/;

/** Eigene Trennzeichen: „\n“ steht für eine neue Zeile, „\t“ für einen Tab. */
const unescapeSeparator = (value) =>
  String(value ?? '').replace(/\\([nt])/g, (_, c) => (c === 'n' ? '\n' : '\t'));

function pushCard(cards, term, definition) {
  const t = term.trim();
  const d = definition.trim();
  if (t || d) cards.push({ term: t.slice(0, MAX_FIELD), definition: d.slice(0, MAX_FIELD) });
}

/** Teilt am ERSTEN Trennzeichen – die Definition darf es selbst enthalten. */
function splitCard(chunk, mode, custom) {
  let index = -1;
  let length = 0;
  if (mode === 'dash') {
    // „Begriff - Definition“ hat Vorrang vor Bindestrichen im Wort („E-Mail“).
    const match = SPACED_DASH.exec(chunk) || ANY_DASH.exec(chunk);
    if (match) [index, length] = [match.index, match[0].length];
  } else {
    const sep = TERM_SEPARATORS[mode] ?? unescapeSeparator(custom);
    if (sep) [index, length] = [chunk.indexOf(sep), sep.length];
  }
  return index < 0 ? [chunk, ''] : [chunk.slice(0, index), chunk.slice(index + length)];
}

/**
 * Zelle in Anführungszeichen, wie Excel/Sheets sie bei Zeilenumbrüchen, Trennzeichen oder " kopieren
 * bzw. als CSV speichern. → { value, end } oder null (dann gelten die Zeichen ganz normal als Text).
 */
function readQuoted(src, start, sep, loose = false) {
  let value = '';
  let i = start + 1;
  for (;;) {
    const quote = src.indexOf('"', i);
    if (quote < 0) return null;
    value += src.slice(i, quote);
    if (src[quote + 1] === '"') {
      value += '"';
      i = quote + 2;
      continue;
    }
    const next = src[quote + 1];
    const closes = next === undefined || next === sep || next === '\n';
    // Ohne Sonderzeichen hätte die Tabelle nicht zitiert – dann gehören die " zum Text.
    return closes && (loose || value.includes(sep) || /[\n"]/.test(value)) ? { value, end: quote + 1 } : null;
  }
}

const NUMBER_CELL = /^[\s\d.,:/%+\-−'’€$£]+$/;

/** Zeilen einer Tabelle (Zellen getrennt durch sep) → Zellen je Zeile, leere Zeilen fallen weg. */
function readRows(src, sep, loose = false) {
  const rows = [];
  let i = 0;
  let allQuoted = true; // jede nicht leere Zelle stand in Anführungszeichen (CSV mit „alle Textzellen zitieren“)
  while (i < src.length) {
    const fields = [];
    for (;;) {
      const quoted = src[i] === '"' ? readQuoted(src, i, sep, loose) : null;
      if (quoted) {
        fields.push(quoted.value);
        i = quoted.end;
      } else {
        let end = i;
        while (end < src.length && src[end] !== sep && src[end] !== '\n') end++;
        const cell = src.slice(i, end);
        fields.push(cell);
        // Zahlen und Daten schreiben LibreOffice („Alle Textzellen in Hochkomma“) und QUOTE_NONNUMERIC ohne "
        if (cell.trim() && !NUMBER_CELL.test(cell)) allQuoted = false;
        i = end;
      }
      if (src[i] !== sep) break;
      i++;
    }
    i++; // Zeilenumbruch
    if (fields.some((field) => field.trim())) rows.push(fields);
  }
  // Stehen ausnahmslos alle Zellen in Anführungszeichen, sind es CSV-Anführungszeichen – auch ohne Sonderzeichen.
  if (!loose && rows.length && /^"|[\n\t;]"/.test(src)) {
    const again = readRows(src, sep, true);
    if (again.quotedAll) return again;
  }
  rows.quotedAll = loose && allQuoted;
  return rows;
}

/**
 * Tab bzw. Semikolon + neue Zeile: wie eine Tabelle lesen (Quizlet-Export, Excel, Google Sheets, CSV).
 * Weitere Zellen gehören zur Definition.
 */
function parseSheet(src, sep) {
  const cards = [];
  // Leere Zellen (z. B. eine nur teilweise genutzte dritte Spalte) hinterlassen kein Trennzeichen
  for (const [term, ...rest] of readRows(src, sep)) pushCard(cards, term, rest.filter((cell) => cell.trim()).join(sep));
  return cards;
}

/**
 * Zerlegt eingefügten Text in Karten → [{ term, definition }].
 * term: 'tab' | 'semicolon' | 'comma' | 'dash' | 'colon' | 'custom', card: 'newline' | 'semicolon' | 'custom'.
 */
export function parseImport(text, { term = 'tab', card = 'newline', customTerm = '', customCard = '' } = {}) {
  const src = String(text ?? '').replace(/\uFEFF/g, '').replace(/\r\n?/g, '\n');
  if ((term === 'tab' || term === 'semicolon') && card === 'newline') return parseSheet(src, TERM_SEPARATORS[term]);
  const sep = CARD_SEPARATORS[card] ?? unescapeSeparator(customCard);
  // Zeilen nur aus Leerzeichen sind leer, Umbrüche am Kartenanfang nur Layout –
  // sonst wäre bei „\n“ als Trennzeichen der Begriff leer.
  const body = src.replace(BLANK_LINES, '');
  const cards = [];
  for (const chunk of sep ? body.split(sep) : [body]) {
    if (chunk.trim()) pushCard(cards, ...splitCard(chunk.replace(LEADING_BREAKS, ''), term, customTerm));
  }
  return cards;
}

/** „Begriff;Definition“ je Zeile, ohne Tabs (CSV aus deutschem Excel)? Dann trennt das Semikolon Begriff und Definition. */
export function looksLikeSemicolonList(text) {
  const src = String(text ?? '').replace(/\uFEFF/g, '').replace(/\r\n?/g, '\n');
  if (src.includes('\t')) return false;
  const rows = readRows(src, ';');
  // Die Zeile, die gerade getippt wird, bekommt ihr Semikolon vielleicht noch
  if (rows.length > 1 && !src.endsWith('\n') && rows.at(-1).length < 2) rows.pop();
  return rows.length > 0 && rows.every((fields) => fields.length > 1);
}

// ---------- Bausteine ----------

let fieldSeq = 0;
const nextFieldId = () => `editor-field-${++fieldSeq}`;
const emptyCard = () => ({ id: uid(), term: '', definition: '' });
const reducedMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
const scrollBehavior = () => (reducedMotion() ? 'auto' : 'smooth');
const modKey = () => (/Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent) ? '⌘' : 'Strg');
const formatNumber = (n) => n.toLocaleString('de-DE');

/** „1 Karte“, „12.000 Karten“ */
const cardCount = (n) => `${formatNumber(n)} ${n === 1 ? 'Karte' : 'Karten'}`;

/** Zeitpunkt eines Entwurfs: „von heute, 18:32 Uhr“, „vom 3. Oktober, 09:15 Uhr“ */
function draftTime(timestamp) {
  const date = new Date(timestamp);
  const now = new Date();
  const time = `${date.toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' })}\u00a0Uhr`;
  const days = Math.round((new Date(now).setHours(0, 0, 0, 0) - new Date(date).setHours(0, 0, 0, 0)) / 86400000);
  if (days === 0) return `von heute, ${time}`;
  if (days === 1) return `von gestern, ${time}`;
  const day = { day: 'numeric', month: 'long', year: date.getFullYear() === now.getFullYear() ? undefined : 'numeric' };
  return `vom ${date.toLocaleDateString('de-DE', day)}, ${time}`;
}

/** Inhalt einer Textarea – der Zeilenumbruch davor schützt einen führenden Umbruch vor dem HTML-Parser. */
const areaText = (value) => `\n${esc(value)}`;

function cardHtml(card, n) {
  const termId = nextFieldId();
  const defId = nextFieldId();
  const filled = card.term.trim() || card.definition.trim();
  return `<li class="editor-card${filled ? ' is-filled' : ''}" data-id="${esc(card.id)}">
    <div class="editor-card-head">
      <span class="editor-card-num" aria-hidden="true">${n}</span>
      <button type="button" class="icon-btn editor-card-delete" data-action="delete" aria-label="Karte ${n} löschen" title="Karte löschen">${icon('trash', 18)}</button>
    </div>
    <div class="editor-card-body">
      <div class="editor-field">
        <textarea class="editor-input" id="${termId}" data-side="term" rows="1" maxlength="${MAX_FIELD}" aria-label="Begriff, Karte ${n}">${areaText(card.term)}</textarea>
        <label class="editor-label" for="${termId}">Begriff</label>
      </div>
      <div class="editor-field">
        <textarea class="editor-input" id="${defId}" data-side="definition" rows="1" maxlength="${MAX_FIELD}" aria-label="Definition, Karte ${n}">${areaText(card.definition)}</textarea>
        <label class="editor-label" for="${defId}">Definition</label>
      </div>
    </div>
  </li>`;
}

function importHtml() {
  const radio = (name, value, label, checked = false) =>
    `<label class="radio"><input type="radio" name="${name}" value="${value}"${checked ? ' checked' : ''}>${label}</label>`;
  const custom = (name, side, label) =>
    `<span class="editor-import-custom">
      <input type="radio" name="${name}" value="custom" aria-label="Eigenes Trennzeichen">
      <input type="text" class="input editor-import-custom-input" data-custom="${side}" maxlength="20" placeholder="Eigenes …" aria-label="${label}" spellcheck="false" autocomplete="off">
    </span>`;
  return `<div class="modal-body editor-import">
    <div class="modal-head">
      <h2 class="modal-title">Karten importieren</h2>
      <button type="button" class="icon-btn" data-close aria-label="Schließen" title="Schließen">${icon('x')}</button>
    </div>
    <p class="modal-text">Kopiere deine Inhalte aus Word, Excel, Google Sheets oder einem Quizlet-Export und füge sie hier ein.</p>
    <div class="editor-import-input">
      <textarea class="input editor-import-text" rows="7" spellcheck="false" autocomplete="off" autofocus aria-label="Text zum Importieren" aria-describedby="editor-import-tab-hint" placeholder="der Hund&#9;the dog&#10;die Katze&#9;the cat&#10;das Haus&#9;the house"></textarea>
      <p class="editor-import-note editor-import-tabhint" id="editor-import-tab-hint"><kbd>Tab</kbd> fügt hier einen Tabulator ein – mit <kbd>Shift</kbd> + <kbd>Tab</kbd> verlässt du das Feld.</p>
    </div>
    <div class="editor-import-options">
      <div class="editor-import-group" role="radiogroup" aria-labelledby="editor-import-term-label">
        <p class="editor-import-legend" id="editor-import-term-label">Zwischen Begriff und Definition</p>
        <div class="editor-import-choices">
          ${radio('editor-term-sep', 'tab', 'Tab', true)}
          ${radio('editor-term-sep', 'semicolon', 'Semikolon')}
          ${radio('editor-term-sep', 'comma', 'Komma')}
          ${radio('editor-term-sep', 'dash', 'Bindestrich')}
          ${radio('editor-term-sep', 'colon', 'Doppelpunkt')}
          ${custom('editor-term-sep', 'term', 'Eigenes Trennzeichen zwischen Begriff und Definition')}
        </div>
      </div>
      <div class="editor-import-group" role="radiogroup" aria-labelledby="editor-import-card-label">
        <p class="editor-import-legend" id="editor-import-card-label">Zwischen Karten</p>
        <div class="editor-import-choices">
          ${radio('editor-card-sep', 'newline', 'Neue Zeile', true)}
          ${radio('editor-card-sep', 'semicolon', 'Semikolon')}
          ${custom('editor-card-sep', 'card', 'Eigenes Trennzeichen zwischen Karten')}
        </div>
      </div>
    </div>
    <p class="editor-import-note">In eigenen Trennzeichen steht <code>\\n</code> für eine neue Zeile und <code>\\t</code> für einen Tab.</p>
    <section class="editor-import-preview" aria-labelledby="editor-import-preview-title">
      <div class="editor-import-preview-head">
        <h3 class="editor-import-preview-title" id="editor-import-preview-title">Vorschau</h3>
        <span class="editor-import-count" aria-live="polite" aria-atomic="true"></span>
      </div>
      <div class="editor-import-box">
        <p class="editor-import-empty">Füge oben Text ein – hier siehst du sofort, welche Karten daraus entstehen.</p>
        <div class="editor-import-cols" aria-hidden="true"><span>Nr.</span><span>Begriff</span><span>Definition</span></div>
        <ol class="editor-import-list"></ol>
      </div>
    </section>
    <div class="modal-actions">
      <span class="editor-import-foot-warn" aria-hidden="true"></span>
      <button type="button" class="btn btn-ghost" data-close>Abbrechen</button>
      <button type="button" class="btn btn-primary" data-import disabled>0 Karten importieren</button>
    </div>
  </div>`;
}

const previewCell = (value, className) =>
  value
    ? `<span class="editor-import-cell ${className}">${esc(value)}</span>`
    : '<span class="editor-import-cell editor-import-missing">fehlt</span>';

/** Tab im Import-Feld als Zeichen einfügen (mit Rückgängig-Unterstützung, wo möglich). */
function insertTab(textarea) {
  if (!document.execCommand('insertText', false, '\t')) {
    textarea.setRangeText('\t', textarea.selectionStart, textarea.selectionEnd, 'end');
    textarea.dispatchEvent(new Event('input', { bubbles: true }));
  }
}

// ---------- Ansicht ----------

export async function renderEditor(ctx, id) {
  let set = id ? await api.get(id) : null;
  if (!ctx.isCurrent()) return;

  // Nach dem ersten ⌘ + S wird aus einem neuen Set ein gespeichertes (siehe switchToEdit).
  let setId = id;
  let isNew = !id;
  const startCards = set?.cards?.length ? set.cards : Array.from({ length: START_ROWS }, emptyCard);
  const saveLabel = isNew ? 'Erstellen' : 'Speichern';
  document.title = isNew ? 'Neues Lernset · Lernfluss' : `Bearbeiten: ${set.title} · Lernfluss`;

  ctx.app.innerHTML = `
    <section class="page page-narrow editor-page">
      <header class="editor-head">
        <a class="back-link" href="${isNew ? '#/' : setUrl(id)}">${icon('arrowLeft', 18)}${isNew ? 'Zur Übersicht' : 'Zurück zum Lernset'}</a>
        <h1 class="page-title">${isNew ? 'Neues Lernset erstellen' : 'Lernset bearbeiten'}</h1>
        <button type="button" class="btn btn-primary" data-action="save">${saveLabel}</button>
      </header>

      <div class="panel editor-meta">
        <div class="editor-field">
          <input class="editor-input editor-input-title" id="editor-title" type="text" maxlength="300" required autocomplete="off" placeholder="Gib einen Titel ein, z. B. „Biologie – Kapitel 3: Zellen“" value="${esc(set?.title ?? '')}">
          <label class="editor-label" for="editor-title">Titel</label>
        </div>
        <div class="editor-field">
          <textarea class="editor-input" id="editor-description" rows="1" maxlength="5000" placeholder="Beschreibung hinzufügen …">${areaText(set?.description ?? '')}</textarea>
          <label class="editor-label" for="editor-description">Beschreibung</label>
        </div>
      </div>

      <div class="editor-toolbar">
        <button type="button" class="btn btn-secondary btn-sm" data-action="import">${icon('import', 18)}Importieren</button>
        <button type="button" class="btn btn-secondary btn-sm editor-swap" data-action="swap" title="Begriffe und Definitionen tauschen">${icon('swap', 18)}<span class="editor-swap-text">Begriffe ⇄ Definitionen tauschen</span></button>
        <span class="editor-count"></span>
      </div>

      <ol class="editor-cards">${startCards.map((card, i) => cardHtml(card, i + 1)).join('')}</ol>

      <button type="button" class="editor-add" data-action="add"><span class="editor-add-label">${icon('plus', 20)}Karte hinzufügen</span></button>

      <div class="editor-foot">
        <p class="editor-hint small muted">Tipp: <kbd>Tab</kbd> im letzten Feld legt eine neue Karte an, <kbd>${modKey()}</kbd> + <kbd>S</kbd> speichert.</p>
        <button type="button" class="btn btn-primary btn-lg" data-action="save">${saveLabel}</button>
      </div>
    </section>`;

  const root = ctx.app.firstElementChild;
  const head = $('.editor-head', root);
  const backLink = $('.back-link', head);
  const heading = $('.page-title', head);
  const titleInput = $('#editor-title', root);
  const descInput = $('#editor-description', root);
  const list = $('.editor-cards', root);
  const counter = $('.editor-count', root);
  const saveButtons = $$('[data-action="save"]', root);
  let saving = false;

  // ---------- Zeilen ----------

  const rows = () => [...list.children].filter((row) => !row.classList.contains('is-removing'));
  const fieldsOf = (row) => [...row.querySelectorAll('textarea')];
  const isEmptyRow = (row) => fieldsOf(row).every((field) => !field.value.trim());

  // Zeilen mit Inhalt tragen .is-filled – so bleibt das Zählen auch bei 10.000 Karten schnell.
  const filledCount = () => list.querySelectorAll('.is-filled:not(.is-removing)').length;
  const updateCount = () => {
    counter.textContent = cardCount(filledCount());
  };

  /** Höhe anpassen, ohne dass die Seite springt (Schrumpfen kann die Scrollposition kappen). */
  function grow(textarea) {
    const y = window.scrollY;
    autoGrow(textarea);
    if (window.scrollY !== y) window.scrollTo(0, y);
  }

  /** Viele Textareas auf einmal: erst alles lesen, dann schreiben – nur ein Layout-Durchlauf. */
  function growAll(fields = $$('textarea.editor-input', root)) {
    const y = window.scrollY;
    for (const field of fields) field.style.height = 'auto';
    const heights = fields.map((field) => field.scrollHeight + field.offsetHeight - field.clientHeight);
    fields.forEach((field, i) => {
      field.style.height = `${heights[i]}px`;
    });
    if (window.scrollY !== y) window.scrollTo(0, y);
  }

  function renumber() {
    rows().forEach((row, i) => {
      const n = String(i + 1);
      const num = row.querySelector('.editor-card-num');
      if (num.textContent === n) return;
      num.textContent = n;
      const [term, definition] = fieldsOf(row);
      term.setAttribute('aria-label', `Begriff, Karte ${n}`);
      definition.setAttribute('aria-label', `Definition, Karte ${n}`);
      row.querySelector('[data-action="delete"]').setAttribute('aria-label', `Karte ${n} löschen`);
    });
    updateCount();
  }

  function animateIn(row) {
    if (reducedMotion()) return;
    row.classList.add('is-new');
    row.addEventListener('animationend', () => row.classList.remove('is-new'), { once: true });
  }

  function addRow({ focus = false } = {}) {
    const template = document.createElement('template');
    template.innerHTML = cardHtml(emptyCard(), rows().length + 1);
    const row = template.content.firstElementChild;
    animateIn(row);
    list.append(row);
    renumber();
    if (focus) {
      fieldsOf(row)[0].focus({ preventScroll: true });
      row.scrollIntoView({ block: 'nearest', behavior: scrollBehavior() });
    }
    return row;
  }

  function clearRowInvalid(row) {
    row.classList.remove('is-invalid');
    for (const field of fieldsOf(row)) {
      field.closest('.editor-field').classList.remove('is-missing');
      field.removeAttribute('aria-invalid');
    }
  }

  function deleteRow(row, viaKeyboard) {
    const all = rows();
    if (all.length === 1) {
      // Die letzte Karte bleibt stehen und wird nur geleert – mit neuer ID,
      // sonst erbt die nächste Eingabe den Lernfortschritt der gelöschten Karte.
      for (const field of fieldsOf(row)) field.value = '';
      row.dataset.id = uid();
      row.classList.remove('is-filled');
      growAll(fieldsOf(row));
      clearRowInvalid(row);
      updateCount();
      scheduleDraft();
      if (viaKeyboard) fieldsOf(row)[0].focus();
      return;
    }
    const index = all.indexOf(row);
    row.classList.add('is-removing');
    row.inert = true;
    renumber();
    scheduleDraft();
    if (viaKeyboard) (all[index + 1] || all[index - 1]).querySelector('[data-action="delete"]').focus();

    if (reducedMotion()) {
      row.remove();
      return;
    }
    const animation = row.animate(
      [
        { height: `${row.offsetHeight}px`, marginBottom: getComputedStyle(row).marginBottom, opacity: 1 },
        { height: '0px', marginBottom: '0px', opacity: 0 },
      ],
      { duration: 220, easing: 'cubic-bezier(0.2, 0.8, 0.2, 1)' },
    );
    animation.onfinish = () => row.remove();
    animation.oncancel = () => row.remove();
  }

  function swapSides() {
    const all = rows();
    if (all.every(isEmptyRow)) {
      toast('Es gibt noch nichts zu tauschen.');
      return;
    }
    for (const row of all) {
      const [term, definition] = fieldsOf(row);
      [term.value, definition.value] = [definition.value, term.value];
      clearRowInvalid(row);
    }
    growAll();
    scheduleDraft();
    toast('Begriffe und Definitionen getauscht');
  }

  /** total: so viele Karten standen im Text (mehr als cards, wenn das Set sonst zu groß würde). */
  function appendImported(cards, total = cards.length) {
    const all = rows();
    for (let i = all.length - 1; i >= 0 && isEmptyRow(all[i]); i--) all[i].remove();
    let n = rows().length;
    const template = document.createElement('template');
    template.innerHTML = cards.map((card) => cardHtml({ id: uid(), ...card }, ++n)).join('');
    const added = [...template.content.children];
    if (added.length <= 60) added.forEach(animateIn);
    list.append(template.content);
    growAll(added.flatMap(fieldsOf));
    renumber();
    scheduleDraft();
    toast(
      total > cards.length ? `${formatNumber(cards.length)} von ${cardCount(total)} importiert` : `${cardCount(cards.length)} importiert`,
      'success',
    );
    const first = added[0];
    if (first.getBoundingClientRect().top > window.innerHeight - 120) {
      first.scrollIntoView({ block: 'start', behavior: scrollBehavior() });
    }
  }

  // ---------- Import-Dialog ----------

  function openImport() {
    const dialog = openDialog(importHtml(), { className: 'modal-wide editor-import-dialog' });
    const text = $('.editor-import-text', dialog);
    const box = $('.editor-import-box', dialog);
    const previewList = $('.editor-import-list', dialog);
    const count = $('.editor-import-count', dialog);
    const submit = $('[data-import]', dialog);
    const footWarn = $('.editor-import-foot-warn', dialog); // die Vorschau liegt auf dem Handy oft außer Sicht
    // Platz bis zur Obergrenze – leere Zeilen zählen nicht, sie fallen beim Speichern weg.
    const room = Math.max(0, MAX_CARDS - filledCount());
    let parsed = [];
    let chosen = false; // Trennzeichen selbst gewählt – sonst erkennt der Dialog „Begriff;Definition“ selbst

    const checked = (name) => $(`input[name="${name}"]:checked`, dialog).value;

    function update() {
      parsed = parseImport(text.value, {
        term: checked('editor-term-sep'),
        card: checked('editor-card-sep'),
        customTerm: $('[data-custom="term"]', dialog).value,
        customCard: $('[data-custom="card"]', dialog).value,
      });
      const total = parsed.length;
      const fits = Math.min(total, room);
      const incomplete = parsed.filter((card) => !card.term || !card.definition).length;
      const warnings = [];
      if (incomplete) warnings.push(`${formatNumber(incomplete)} unvollständig`);
      if (total > room) {
        warnings.push(
          room
            ? `nur noch ${formatNumber(room)} ${room === 1 ? 'passt' : 'passen'} in dieses Lernset`
            : `das Lernset ist voll (höchstens ${formatNumber(MAX_CARDS)} Karten)`,
        );
      }
      box.classList.toggle('is-empty', !total);
      count.innerHTML = total
        ? [cardCount(total), ...warnings.map((warning) => `<span class="editor-import-warn">${warning}</span>`)].join(' · ')
        : '';
      previewList.innerHTML =
        parsed
          .slice(0, PREVIEW_LIMIT)
          .map(
            (card, i) => `<li class="editor-import-row">
              <span class="editor-import-num">${i + 1}</span>
              ${previewCell(card.term, 'editor-import-term')}
              ${previewCell(card.definition, 'editor-import-def')}
            </li>`,
          )
          .join('') +
        (total > PREVIEW_LIMIT ? `<li class="editor-import-more">… und ${formatNumber(total - PREVIEW_LIMIT)} weitere</li>` : '');
      submit.disabled = !fits;
      submit.textContent = `${cardCount(fits)} importieren`;
      footWarn.textContent = total ? warnings.join(' · ') : '';
    }

    function detectSeparator() {
      if (chosen) return;
      const term = looksLikeSemicolonList(text.value) ? 'semicolon' : 'tab';
      $(`input[name="editor-term-sep"][value="${term}"]`, dialog).checked = true;
      $('input[name="editor-card-sep"][value="newline"]', dialog).checked = true;
    }

    text.addEventListener('input', () => {
      detectSeparator();
      update();
    });
    text.addEventListener('keydown', (e) => {
      if (e.key !== 'Tab' || e.shiftKey || e.altKey || e.ctrlKey || e.metaKey) return;
      e.preventDefault();
      insertTab(text);
    });
    dialog.addEventListener('change', (e) => {
      if (e.target.type !== 'radio') return;
      chosen = true;
      update();
    });
    // Eigenes Trennzeichen erst wählen, wenn dort getippt oder hineingeklickt wird –
    // wer nur mit Tab durch den Dialog geht, ändert damit nichts.
    for (const input of $$('[data-custom]', dialog)) {
      const radio = input.previousElementSibling;
      const choose = () => {
        radio.checked = true;
        chosen = true;
        update();
      };
      input.addEventListener('input', choose);
      input.addEventListener('click', () => {
        if (!radio.checked) choose();
      });
    }
    submit.addEventListener('click', () => {
      const cards = parsed.slice(0, room);
      if (!cards.length) return;
      dialog.close();
      appendImported(cards, parsed.length);
    });

    update();
    text.focus();
  }

  // ---------- Prüfen & Speichern ----------

  function collect() {
    const cards = [];
    for (const row of rows()) {
      const [term, definition] = fieldsOf(row).map((field) => field.value.trim());
      if (term || definition) cards.push({ id: row.dataset.id, term, definition });
    }
    return { title: titleInput.value.trim(), description: descInput.value.trim(), cards };
  }

  let baseline = JSON.stringify(collect());
  const isDirty = () => JSON.stringify(collect()) !== baseline;

  // ---------- Entwurf: Ungespeichertes bleibt lokal erhalten ----------
  // (Server nicht erreichbar, Seite neu geladen, Tab geschlossen)

  let draftTimer = 0;
  let draftOffer = null; // älterer Entwurf, über den noch nicht entschieden wurde

  function removeDraft() {
    clearTimeout(draftTimer);
    draftTimer = 0;
    try {
      localStorage.removeItem(draftKey(setId));
    } catch {
      // Speicher nicht verfügbar
    }
  }

  function writeDraft() {
    clearTimeout(draftTimer);
    draftTimer = 0;
    if (draftOffer) return; // den angebotenen Entwurf nicht überschreiben
    const json = JSON.stringify(collect());
    if (json === baseline) {
      removeDraft();
      return;
    }
    try {
      localStorage.setItem(draftKey(setId), `{"savedAt":${Date.now()},"data":${json}}`);
    } catch {
      removeDraft(); // zu groß oder gesperrt – lieber kein Entwurf als ein veralteter
    }
  }

  function scheduleDraft() {
    clearTimeout(draftTimer);
    draftTimer = setTimeout(writeDraft, DRAFT_DELAY);
  }

  function readDraft() {
    try {
      const { savedAt, data } = JSON.parse(localStorage.getItem(draftKey(setId))) ?? {};
      if (typeof data?.title !== 'string' || typeof data.description !== 'string' || !Array.isArray(data.cards)) return null;
      const cards = data.cards
        .filter((card) => typeof card?.term === 'string' && typeof card.definition === 'string')
        .map((card) => ({ id: typeof card.id === 'string' && card.id ? card.id : uid(), term: card.term, definition: card.definition }));
      return { savedAt: Number(savedAt) || Date.now(), data: { title: data.title, description: data.description, cards } };
    } catch {
      return null;
    }
  }

  function offerDraft(draft) {
    const banner = document.createElement('div');
    banner.className = 'editor-draft';
    banner.setAttribute('role', 'status');
    banner.innerHTML = `
      <p class="editor-draft-text">${icon('clock', 20)}<span>Du hast ungespeicherte Änderungen ${esc(draftTime(draft.savedAt))}.</span></p>
      <div class="editor-draft-actions">
        <button type="button" class="btn btn-primary btn-sm" data-action="restore-draft">Wiederherstellen</button>
        <button type="button" class="btn btn-ghost btn-sm" data-action="discard-draft">Verwerfen</button>
      </div>`;
    head.after(banner);
    draftOffer = { banner, data: draft.data };
  }

  function closeDraftOffer() {
    draftOffer?.banner.remove();
    draftOffer = null;
  }

  async function restoreDraft() {
    // Was seit dem Öffnen geändert wurde, würde ersetzt – erst nachfragen.
    if (isDirty()) {
      const ok = await confirmDialog({
        title: 'Ältere Änderungen wiederherstellen?',
        text: 'Was du seit dem Öffnen geändert hast, geht dabei verloren.',
        confirmLabel: 'Wiederherstellen',
        danger: true,
      });
      if (!ok || !ctx.isCurrent() || !draftOffer) return;
    }
    const { data } = draftOffer;
    closeDraftOffer();
    titleInput.value = data.title;
    descInput.value = data.description;
    clearTitleInvalid();
    const cards = data.cards.length ? data.cards : Array.from({ length: START_ROWS }, emptyCard);
    list.innerHTML = cards.map((card, i) => cardHtml(card, i + 1)).join('');
    growAll();
    renumber();
    writeDraft();
    titleInput.focus();
    toast('Änderungen wiederhergestellt', 'success');
  }

  function discardDraft() {
    closeDraftOffer();
    writeDraft(); // löscht den alten Entwurf – oder sichert, was inzwischen geändert wurde
    titleInput.focus();
  }

  function clearTitleInvalid() {
    titleInput.closest('.editor-field').classList.remove('is-invalid');
    titleInput.removeAttribute('aria-invalid');
  }

  function flagTitle() {
    const field = titleInput.closest('.editor-field');
    field.classList.add('is-invalid');
    titleInput.setAttribute('aria-invalid', 'true');
    field.classList.remove('is-shaking');
    void field.offsetWidth; // Animation neu starten
    field.classList.add('is-shaking');
    titleInput.focus();
    toast('Bitte gib einen Titel ein.', 'error');
  }

  function validate() {
    const data = collect();
    if (!data.title) {
      flagTitle();
      return null;
    }

    const broken = [];
    for (const row of rows()) {
      const missing = fieldsOf(row).filter((field) => !field.value.trim());
      if (missing.length === 1) broken.push({ row, field: missing[0] });
    }
    if (broken.length) {
      for (const { row, field } of broken) {
        row.classList.add('is-invalid');
        field.closest('.editor-field').classList.add('is-missing');
        field.setAttribute('aria-invalid', 'true');
      }
      broken[0].field.focus({ preventScroll: true });
      broken[0].row.scrollIntoView({ block: 'center', behavior: scrollBehavior() });
      toast(`Bei ${cardCount(broken.length)} fehlt noch Begriff oder Definition.`, 'error');
      return null;
    }

    if (data.cards.length < MIN_CARDS) {
      const row = rows().find(isEmptyRow) || addRow();
      fieldsOf(row)[0].focus({ preventScroll: true });
      row.scrollIntoView({ block: 'center', behavior: scrollBehavior() });
      toast('Ein Lernset braucht mindestens 2 Karten.', 'error');
      return null;
    }
    if (data.cards.length > MAX_CARDS) {
      toast(`Ein Lernset kann höchstens ${formatNumber(MAX_CARDS)} Karten enthalten.`, 'error');
      return null;
    }
    return data;
  }

  function setSaving(on) {
    saving = on;
    for (const button of saveButtons) button.disabled = on;
    root.toggleAttribute('aria-busy', on);
  }

  /** Nach dem ersten ⌘ + S: Aus „Neues Lernset“ wird die Bearbeitung des gespeicherten Sets. */
  function switchToEdit(newId) {
    removeDraft(); // Entwurf unter „new“
    setId = newId;
    isNew = false;
    ctx.replaceHash(setUrl(newId, 'edit'));
    backLink.setAttribute('href', setUrl(newId));
    backLink.innerHTML = `${icon('arrowLeft', 18)}Zurück zum Lernset`;
    heading.textContent = 'Lernset bearbeiten';
    for (const button of saveButtons) button.textContent = 'Speichern';
  }

  /** stay: im Editor bleiben (⌘ + S), sonst danach zur Set-Seite. */
  async function save({ stay = false } = {}) {
    if (saving) return;
    if (stay && !isNew && !isDirty()) {
      toast('Gespeichert', 'success');
      return;
    }
    const data = validate();
    if (!data) return;
    // Wer speichert, entscheidet sich für den aktuellen Stand – ein angebotener Entwurf ist damit erledigt.
    closeDraftOffer();
    setSaving(true);
    try {
      let saved;
      if (isNew) {
        saved = await api.create(data);
      } else {
        // Lernfortschritt gelöschter Karten verwerfen.
        const ids = new Set(data.cards.map((card) => card.id));
        const progress = Object.fromEntries(Object.entries(set.progress || {}).filter(([cardId]) => ids.has(cardId)));
        saved = await api.update(setId, { ...data, progress });
      }
      if (!ctx.isCurrent()) return;
      // Ausgangslage ist, was gespeichert wurde – nicht, was inzwischen getippt wurde.
      baseline = JSON.stringify(data);
      if (!stay) {
        removeDraft();
        ctx.setLeaveGuard(null);
        toast(isNew ? 'Lernset erstellt' : 'Änderungen gespeichert', 'success');
        location.hash = setUrl(saved.id);
        return;
      }
      set = saved;
      toast(isNew ? 'Lernset erstellt' : 'Gespeichert', 'success');
      if (isNew) switchToEdit(saved.id);
      document.title = `Bearbeiten: ${saved.title} · Lernfluss`;
      writeDraft(); // löscht den Entwurf – oder sichert, was während des Speicherns getippt wurde
    } catch (err) {
      if (!ctx.isCurrent()) return;
      writeDraft(); // falls die Seite jetzt doch neu geladen wird
      toast(`Speichern fehlgeschlagen: ${err.message}`, 'error');
    } finally {
      if (ctx.isCurrent()) setSaving(false);
    }
  }

  // ---------- Ereignisse ----------

  root.addEventListener('click', (e) => {
    const button = e.target.closest('[data-action]');
    if (!button) return;
    const action = button.dataset.action;
    if (action === 'save') save();
    else if (action === 'add') addRow({ focus: true });
    else if (action === 'delete') deleteRow(button.closest('.editor-card'), e.detail === 0);
    else if (action === 'import') openImport();
    else if (action === 'swap') swapSides();
    else if (action === 'restore-draft') restoreDraft();
    else if (action === 'discard-draft') discardDraft();
  });

  root.addEventListener('input', (e) => {
    const target = e.target;
    scheduleDraft();
    if (target === titleInput) {
      clearTitleInvalid();
      return;
    }
    if (target.matches('textarea.editor-input')) grow(target);
    const row = target.closest('.editor-card');
    if (!row) return;
    clearRowInvalid(row);
    const filled = !isEmptyRow(row);
    if (filled !== row.classList.contains('is-filled')) {
      row.classList.toggle('is-filled', filled);
      updateCount();
    }
  });

  root.addEventListener('animationend', (e) => {
    if (e.target.classList.contains('is-shaking')) e.target.classList.remove('is-shaking');
  });

  titleInput.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' || e.isComposing) return;
    e.preventDefault();
    descInput.focus();
  });

  // Tab in der Beschreibung springt gleich zum ersten Begriff – Importieren/Tauschen liegen mit Shift + Tab davor.
  descInput.addEventListener('keydown', (e) => {
    if (e.key !== 'Tab' || e.shiftKey || e.altKey || e.ctrlKey || e.metaKey || e.isComposing) return;
    const first = rows()[0];
    if (!first) return;
    e.preventDefault();
    fieldsOf(first)[0].focus();
  });

  // Tab in der Definition springt zum nächsten Begriff (am Löschen-Button vorbei);
  // im letzten Definitionsfeld entsteht eine neue Karte (wie bei Quizlet). Ist die letzte
  // Karte noch ganz leer, geht es normal weiter – so kommt man per Tastatur bis „Erstellen“.
  list.addEventListener('keydown', (e) => {
    if (e.key !== 'Tab' || e.shiftKey || e.altKey || e.ctrlKey || e.metaKey || e.isComposing) return;
    if (e.target.dataset?.side !== 'definition') return;
    const all = rows();
    const index = all.indexOf(e.target.closest('.editor-card'));
    const next = all[index + 1];
    if (next) {
      e.preventDefault();
      fieldsOf(next)[0].focus();
    } else if (!isEmptyRow(all[index])) {
      e.preventDefault();
      addRow({ focus: true });
    }
  });

  // ⌘ / Strg + S speichert zwischendurch – man bleibt im Editor.
  const onKeydown = (e) => {
    if (!(e.metaKey || e.ctrlKey) || e.altKey || String(e.key).toLowerCase() !== 's') return;
    e.preventDefault();
    if (!e.repeat && !document.querySelector('dialog[open]')) save({ stay: true });
  };

  const onBeforeUnload = (e) => {
    if (draftTimer) writeDraft();
    if (!isDirty()) return;
    e.preventDefault();
    e.returnValue = '';
  };

  const onVisibilityChange = () => {
    if (document.visibilityState === 'hidden' && draftTimer) writeDraft();
  };

  // Schatten-Linie unter dem Kopfbereich, sobald er klebt.
  let stickTop = null;
  const measureStick = () => {
    const style = getComputedStyle(head);
    stickTop = style.position === 'sticky' ? parseFloat(style.top) || 0 : null;
  };
  const onScroll = () => {
    const stuck = stickTop !== null && window.scrollY > 0 && head.getBoundingClientRect().top <= stickTop + 0.5;
    head.classList.toggle('is-stuck', stuck);
  };
  const onResize = () => {
    measureStick();
    onScroll();
  };

  // Breite geändert (Fenster, Umbruch auf eine Spalte, Zoom) → Höhen neu berechnen.
  let lastWidth = root.clientWidth;
  const resizeObserver = new ResizeObserver(() => {
    if (root.clientWidth === lastWidth) return;
    lastWidth = root.clientWidth;
    growAll();
  });
  resizeObserver.observe(root);

  document.addEventListener('keydown', onKeydown);
  document.addEventListener('visibilitychange', onVisibilityChange);
  window.addEventListener('beforeunload', onBeforeUnload);
  window.addEventListener('scroll', onScroll, { passive: true });
  window.addEventListener('resize', onResize);
  ctx.onCleanup(() => {
    clearTimeout(draftTimer);
    document.removeEventListener('keydown', onKeydown);
    document.removeEventListener('visibilitychange', onVisibilityChange);
    window.removeEventListener('beforeunload', onBeforeUnload);
    window.removeEventListener('scroll', onScroll);
    window.removeEventListener('resize', onResize);
    resizeObserver.disconnect();
  });

  ctx.setLeaveGuard(() => {
    if (!isDirty()) {
      if (draftTimer) writeDraft(); // z. B. gerade wieder rückgängig gemacht → Entwurf weg
      return true;
    }
    return confirmDialog({
      title: 'Änderungen verwerfen?',
      text: 'Du hast ungespeicherte Änderungen. Wenn du die Seite verlässt, gehen sie verloren.',
      confirmLabel: 'Verwerfen',
      danger: true,
    }).then((discard) => {
      // Ein noch nicht entschiedener älterer Entwurf bleibt für das nächste Mal erhalten.
      if (discard && !draftOffer) removeDraft();
      return discard;
    });
  });

  renumber();
  growAll();
  measureStick();
  onScroll();

  const draft = readDraft();
  if (draft && JSON.stringify(draft.data) === baseline) removeDraft();
  else if (draft) offerDraft(draft);

  if (isNew) titleInput.focus();
}
