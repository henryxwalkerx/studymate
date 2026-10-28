/* =========================================================
   Lernfluss – Lernmodus
   Wie Quizlet „Lernen“: kurze Runden, erst Multiple Choice,
   danach selbst schreiben. Stufen: 0 = Neu, 1 = Vertraut, 2 = Beherrscht.
   ========================================================= */

import {
  STAGE_MASTERED,
  $,
  $$,
  esc,
  pick,
  plural,
  percent,
  formatPercent,
  shuffle,
  setUrl,
  learnableCards,
  stageOf,
  countStages,
  icon,
  segBar,
  updateSegBar,
  stageBadge,
  ring,
  openDialog,
  confirmDialog,
  confetti,
  api,
  createSaver,
  toast,
} from '../core.js';

// ---------- Einstellungen ----------

const DEFAULT_SETTINGS = {
  answerWith: 'definition', // 'definition' | 'term' | 'both'
  mc: true,
  written: true,
  roundSize: 7,
  caseSensitive: false,
};
const ANSWER_WITH = ['definition', 'term', 'both'];
const ROUND_SIZES = [5, 7, 10, 15, 20];
const ANSWER_HINTS = {
  definition: 'Bei „Definition“ siehst du den Begriff und antwortest mit der Definition.',
  term: 'Bei „Begriff“ siehst du die Definition und antwortest mit dem Begriff.',
  both: 'Bei „Beidem“ wechselt die Richtung zufällig von Frage zu Frage.',
};

// ---------- Ablauf ----------

const FAMILIAR_SHARE = 0.6; // höchstens so viele „vertraute“ Karten pro Runde
const GUARD_MS = 300; // Tasten/Klicks direkt nach einer Rückmeldung ignorieren
const QUESTION_GUARD_MS = 450; // neue Frage: so lange zählt keine Antwort (Doppelklick/-tippen zum Weitergehen)
const DONE_GUARD_MS = 1000; // Abschluss: erst einmal ansehen, bevor Enter weitergeht
const ADVANCE_MS = { mc: 1000, written: 1300 };
const RETRY_GAP = 2; // mindestens so viele andere Fragen zwischen Fehler und Wiederholung bzw. nächstem Aufstieg
const IDLE_MS = 2 * 60000; // längere Pausen zählen höchstens so lange als Lernzeit
const LONG_ANSWER = 60; // Zeichen – längere Antworten muss man beim Schreiben nicht abtippen (siehe makeQuestion)

const PRAISE = ['Super!', 'Richtig!', 'Klasse!', 'Weiter so!', 'Genau!', 'Perfekt!', 'Stark!', 'Sehr gut!'];
const ENCOURAGE = [
  'Nicht ganz – das lernst du noch!',
  'Kein Problem, Übung macht den Meister.',
  'Noch nicht – das wird schon!',
  'Nicht schlimm – gleich nochmal üben.',
];
const DONT_KNOW = [
  'Kein Problem, Übung macht den Meister.',
  'Macht nichts – schau dir die Antwort in Ruhe an.',
  'Kein Stress – so lernst du sie kennen.',
];
const ALMOST = 'Fast richtig! Achte auf die Schreibweise.';
const ALMOST_ARTICLE = 'Fast richtig! Achte auf den Artikel.';
const ALMOST_FIRST_WORD = 'Fast richtig! Achte auf das erste Wort.';
const NOT_YET = 'Richtig! Noch einmal, dann sitzt es.'; // richtig, aber die Karte steigt (noch) nicht auf
const ROUND_TITLES = ['Gut gemacht!', 'Du machst Fortschritte!', 'Stark, bleib dran!'];

const MODIFIER_KEYS = new Set([
  'Shift', 'Control', 'Alt', 'AltGraph', 'Meta', 'CapsLock', 'Fn', 'FnLock',
  'NumLock', 'ScrollLock', 'Hyper', 'Super', 'OS', 'Dead', 'Process', 'Unidentified',
]);

const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

/** Gespeicherte Einstellungen über die Standardwerte legen und prüfen. */
function normalizeSettings(raw) {
  const s = { ...DEFAULT_SETTINGS, ...(isObject(raw) ? raw : {}) };
  const out = {
    answerWith: ANSWER_WITH.includes(s.answerWith) ? s.answerWith : DEFAULT_SETTINGS.answerWith,
    mc: typeof s.mc === 'boolean' ? s.mc : DEFAULT_SETTINGS.mc,
    written: typeof s.written === 'boolean' ? s.written : DEFAULT_SETTINGS.written,
    roundSize: ROUND_SIZES.includes(Number(s.roundSize)) ? Number(s.roundSize) : DEFAULT_SETTINGS.roundSize,
    caseSensitive: s.caseSensitive === true,
  };
  if (!out.mc && !out.written) out.mc = out.written = true;
  return out;
}

// ---------- Antworten prüfen ----------

// So tippt man diese Zeichen auf der Tastatur (längere zuerst: <=> vor <=); * ist der Malpunkt
const TYPED_SYMBOLS = { '<=>': '⇔', '<->': '↔', '<=': '≤', '>=': '≥', '!=': '≠', '->': '→', '=>': '⇒', '♯': '#', '*': '·', '⋅': '·', '∙': '·' };
const TYPED_SYMBOL = /<=>|<->|<=|>=|!=|->|=>|[♯*⋅∙]/g;

// Unsichtbares: weiches Trennzeichen, Zeichen ohne Breite, Schreibrichtung, Emoji- oder Textdarstellung (❤/❤️) –
// aber nicht die Tag-Zeichen, die die Flaggen von England, Schottland und Wales unterscheiden
const INVISIBLE = /(?![\u{E0001}\u{E0020}-\u{E007F}])\p{Cf}|[\uFE0E\uFE0F]/gu;

/**
 * Vereinheitlicht eine Antwort für den Vergleich. compat: auch gleichsetzen, was man nur anders tippen kann
 * (H₂O = H2O, ≤ = <=) – nicht beim Vergleich zweier Fragen: ℝ und R sind verschiedene.
 * factorial: Ein ! am Ende gehört dazu (5!), sonst fällt es wie jedes Satzzeichen am Ende weg.
 */
function normalizeAnswer(text, caseSensitive = false, { compat = true, factorial = false } = {}) {
  const s = String(text ?? '')
    .normalize('NFC')
    .replace(INVISIBLE, '')
    .replace(/[‘’‚‛′´`‹›]/g, "'") // ‘ ’ ‚ ‛ ′ ´ ` ‹ ›
    .replace(/[“”„‟″«»]/g, '"') // “ ” „ ‟ ″ « »
    .normalize(compat ? 'NFKC' : 'NFC') // hoch-/tiefgestellt wie normal: H₂O = H2O, m² = m2, Na⁺ = Na+, … = ... (erst nach ´ und ″)
    .replace(/[‐-―−]/g, '-') // Gedanken-/Bindestriche, Minus
    .replace(/\^\s*(?=[\p{N}+-])/gu, (caret) => (compat ? '' : caret)) // x^2 wie x², 10^-3 wie 10⁻³ (auch x ^ 2)
    .replace(TYPED_SYMBOL, (typed) => (compat ? TYPED_SYMBOLS[typed] : typed))
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/\s*[.!?,;:]+$/, (end, at, all) => (/^[\s.!?,;:]+$/.test(all) ? end : factorial && end.trim() === '!' ? '!' : '')); // nur Satzzeichen („;“, „? :“): bleibt
  return caseSensitive ? s : s.toLocaleLowerCase('de');
}

/** Für „Fast richtig“: Umlaute/ß umschreiben, Akzente und Groß-/Kleinschreibung ignorieren. */
const fold = (s) =>
  s
    .toLocaleLowerCase('de')
    .replace(/ä/g, 'ae')
    .replace(/ö/g, 'oe')
    .replace(/ü/g, 'ue')
    .replace(/ß/g, 'ss')
    .normalize('NFD')
    .replace(/[\u0300-\u0337\u0339-\u036F]/g, ''); // Akzente – aber nicht den Strich in ≠ ∉ ⊄

/** Wie fold, aber Umlaute ohne Punkte (ä → a) – „schon“ statt „schön“ ist auch ein Schreibfehler. */
const plain = (s) =>
  s
    .toLocaleLowerCase('de')
    .replace(/ß/g, 'ss')
    .normalize('NFD')
    .replace(/[\u0300-\u0337\u0339-\u036F]/g, '');

/**
 * Editierdistanz, in der auch das Vertauschen zweier Nachbarzeichen nur einen Fehler zählt.
 * Nur bis max genau (größere Abstände → max + 1).
 */
function editDistance(a, b, max) {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  const big = max + 1;
  let older = null; // Zeile i - 2 (für Vertauschungen)
  let prev = new Array(b.length + 1);
  let cur = new Array(b.length + 1);
  for (let j = 0; j <= b.length; j++) prev[j] = Math.min(j, big);
  for (let i = 1; i <= a.length; i++) {
    // Nur ein Band um die Diagonale berechnen
    const from = Math.max(1, i - max);
    const to = Math.min(b.length, i + max);
    cur[from - 1] = from === 1 ? Math.min(i, big) : big;
    let best = cur[from - 1];
    for (let j = from; j <= to; j++) {
      let value = Math.min(prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1), prev[j] + 1, cur[j - 1] + 1, big);
      if (older && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) value = Math.min(value, older[j - 2] + 1);
      cur[j] = value;
      if (value < best) best = value;
    }
    if (to < b.length) cur[to + 1] = big;
    if (best >= big) return big;
    [older, prev, cur] = [prev, cur, older ?? new Array(b.length + 1)];
  }
  return Math.min(prev[b.length], big);
}

/**
 * Dasselbe Wort, nur verschrieben? Zahlen, kurze Wörter und ein anderer Wortanfang
 * zählen nicht (1914/1918, Haus/Maus, abfahren/anfahren).
 */
function isSlip(given, word) {
  if (given === word) return true;
  if (fold(given) === fold(word)) return true; // Groß-/Kleinschreibung, ae statt ä, ss statt ß, Akzente (Ziffern bleiben gleich)
  if (/\d/.test(given + word)) return false; // Zahlen sind richtig oder falsch
  const x = plain(given);
  const y = plain(word);
  if (x === y) return true; // Umlautpunkte vergessen
  // In Formeln sind andere Rechen- oder Satzzeichen kein Tippfehler (a-b=b-a/a-b≠b-a, (a+b)·c/(a+b):c, &&/||) –
  // in einem HTML-Tag (<body>) sind < und > aber Klammern: ein vergessenes > ist ein Tippfehler
  const tag = /^<\/?\p{L}[^<>]*>$/u.test(word);
  const ops = (t) => (tag ? t.replace(/^<|>$/g, '') : t).normalize('NFD').replace(/[^\p{Sm}\u0338&]/gu, '');
  const formula = ops(word) !== '' || !/\p{L}{3}/u.test(word);
  if (formula && (ops(given) !== ops(word) || !marksFit(given, word))) return false;
  const length = [...y].length;
  const max = length >= 12 ? 2 : length >= 6 ? 1 : 0;
  return max > 0 && x.slice(0, 2) === y.slice(0, 2) && editDistance(x, y, max) <= max;
}

// Artikel (Deutsch, Englisch, Französisch, Spanisch, Italienisch)
const ARTICLES = new Set(
  'der die das den dem des ein eine einen einem einer eines the a an le la les un une el los las una unos unas il lo gli uno'.split(' '),
);
// Nicht immer ein Artikel: „an Bord“, „a casa“, „il faut“, „lo siento“, „gli piace“
const NOT_ALWAYS_ARTICLES = new Set(['a', 'an', 'il', 'lo', 'gli']);

/** Führenden Artikel abtrennen: „der Hund“ → ['der', 'Hund'], ohne Artikel → ['', text]. */
function splitArticle(text) {
  const space = text.indexOf(' ');
  const first = text.slice(0, Math.max(space, 0)).toLocaleLowerCase('de');
  return ARTICLES.has(first) ? [first, text.slice(space + 1)] : ['', text];
}

/** Nur der Artikel am Anfang fehlt, ist zu viel oder ein anderer (beide Antworten normalisiert)? */
function onlyArticleDiffers(a, b) {
  const [x, restA] = splitArticle(a);
  const [y, restB] = splitArticle(b);
  return x !== y && restA === restB;
}

// Satzzeichen, die wie Rechenzeichen etwas bedeuten können (a : b, a · b, N/m) – ohne # und Satzende/-trennung
const MARK = /(?![#"'.,;!?¿¡])[\p{Pc}\p{Pd}\p{Po}]/gu;

/**
 * Dieselben Buchstaben, nur Leer- oder Satzzeichen anders (zu Hause/zuhause, E-Mail/Email, z. B./zB)?
 * Symbole zählen mit (x < y/x > y, C/C++), ebenso # (C/C#). Satzzeichen dürfen fehlen oder dazukommen,
 * aber nicht durch andere ersetzt sein (a : b/a · b). Mit Zahlen zählen nur Leerzeichen (50 %/50%).
 */
function sameLetters(a, b) {
  const squeeze = (s) => fold(s).replace(/ /g, '');
  if (/\p{N}/u.test(a + b)) return squeeze(a) === squeeze(b); // sonst richtig oder falsch (1,5/15)
  const only = (s) => fold(s).replace(/(?!#)[\s\p{P}]/gu, '');
  const x = only(a);
  if (!/\p{L}/u.test(x) || x !== only(b)) return false; // ohne Buchstaben: „=“ für „≠“ ist falsch
  return marksFit(a, b);
}

/** Satzzeichen dürfen fehlen oder dazukommen, aber nicht ersetzt sein: Die kürzere Folge kommt in der längeren vor. */
function marksFit(a, b) {
  let [shorter, longer] = [a.match(MARK) ?? [], b.match(MARK) ?? []];
  if (shorter.length > longer.length) [shorter, longer] = [longer, shorter];
  let i = 0;
  for (const mark of longer) if (mark === shorter[i]) i++;
  return i === shorter.length;
}

// Hoch- und tiefgestellte Zeichen
const RAISED = /[\u00B2\u00B3\u00B9\u2070\u2071\u2074-\u207F]/;
const LOWERED = /[\u2080-\u209C]/;
/** Höhe jeder Ziffer, jedes Vorzeichens und jedes hoch-/tiefgestellten Zeichens der Reihe nach: 1 hoch (auch x^2), 2 tief, 0 normal. */
function heights(text) {
  const out = [];
  let caret = 0; // 1 = direkt nach ^, 2 = in den Ziffern danach
  // Wie beim Vergleich: Striche sind Minus, getippte Pfeile (->, <->) kein Vorzeichen
  for (const ch of String(text ?? '').replace(/[‐-―−]/g, '-').replace(/<?->/g, '→')) {
    if (ch === '^') caret = 1;
    else if (RAISED.test(ch)) out.push(1);
    else if (LOWERED.test(ch)) out.push(2);
    else if (/\p{N}/u.test(ch)) {
      out.push(caret ? 1 : 0);
      caret = caret ? 2 : 0;
    } else if (/[+\-＋－﹢﹣]/.test(ch)) {
      out.push(caret === 1 ? 1 : 0);
      if (caret === 2) caret = 0;
    } else if (caret !== 1 || !/\s/.test(ch)) caret = 0; // x ^ 2: Leerzeichen nach ^ zählen nicht
  }
  return out;
}

// Lösungen, bei denen das ! am Ende zur Sache gehört: Fakultät (5!, n!, (n+1)!, n!/k!)
const FACTORIAL = /^(?:\S*[\p{N})]|(?:\S*[/·*(])?\p{L})!$/u;

/** Prüft eine geschriebene Antwort → 'correct' | 'almost' | 'wrong'. */
function checkAnswer(given, correct, caseSensitive) {
  // Ein ! am Ende zählt nur bei einer Fakultät – sonst ist es Satzzeichen („42!“ für „42“ stimmt)
  const factorial = FACTORIAL.test(normalizeAnswer(correct, true, { factorial: true }));
  const a = normalizeAnswer(given, caseSensitive, { factorial });
  const b = normalizeAnswer(correct, caseSensitive, { factorial });
  if (a === b) {
    // Hoch- statt tiefgestellt getippt (CO² für CO₂) oder umgekehrt: nur fast richtig. Stelle für Stelle
    // (H³O+ für H₃O⁺) – passt die Zahl der Stellen nicht, fürs Ganze.
    const [g, c] = [heights(given), heights(correct)];
    const kinds = (h) => h.reduce((all, x) => all | x, 0);
    const clash = g.length === c.length ? g.some((x, i) => x && c[i] && x !== c[i]) : kinds(g) && kinds(c) && !(kinds(g) & kinds(c));
    return clash ? 'almost' : 'correct';
  }
  if (onlyArticleDiffers(a, b) || sameLetters(a, b)) return 'almost';
  // Sonst „fast richtig“ nur, wenn jedes Wort höchstens verschrieben ist
  const words = a.split(' ');
  const target = b.split(' ');
  return words.length === target.length && target.every((word, i) => isSlip(words[i], word)) ? 'almost' : 'wrong';
}

/** Prüft gegen alle gültigen Antworten (die eigene zuerst) → { verdict, answer }. */
function gradeAnswer(given, accepted, caseSensitive) {
  let best = { verdict: 'wrong', answer: accepted[0] };
  for (const answer of accepted) {
    const verdict = checkAnswer(given, answer, caseSensitive);
    if (verdict === 'correct') return { verdict, answer };
    if (verdict === 'almost' && best.verdict === 'wrong') best = { verdict, answer };
  }
  return best;
}

/** Rückmeldung zu „fast richtig“: Artikel (bzw. erstes Wort, wenn es keiner sein muss) oder Schreibweise. */
function almostHint(given, answer, caseSensitive) {
  const a = normalizeAnswer(given, caseSensitive);
  const b = normalizeAnswer(answer, caseSensitive);
  if (!onlyArticleDiffers(a, b)) return ALMOST;
  const words = [splitArticle(a)[0], splitArticle(b)[0]];
  return words.some((word) => NOT_ALWAYS_ARTICLES.has(word)) ? ALMOST_FIRST_WORD : ALMOST_ARTICLE;
}

/** Rückmeldung zu „richtig“: Lob – oder der Hinweis, dass die Karte noch einmal kommt. */
const praise = (promoted) => (promoted ? pick(PRAISE) : NOT_YET);

// ---------- Runden und Fragen ----------

/** Zu lang zum Abtippen, und die andere Seite ist höchstens halb so lang (z. B. Fachbegriff ↔ Erklärung)? */
const tooLongToType = (answer, prompt) => answer.length > LONG_ANSWER && prompt.length * 2 <= answer.length;

/** Fragetyp für eine Stufe: mit beiden Typen erst Multiple Choice, dann Schreiben. */
const questionType = (stage, settings) =>
  settings.mc && settings.written ? (stage === 0 ? 'mc' : 'written') : settings.mc ? 'mc' : 'written';

/** Karten einer Runde: vertraute (max. 60 %), dann neue, Rest wieder vertraute. */
function pickRoundCards(cards, stageFor, misses, size) {
  // Zuvor falsch beantwortete Karten zuerst, sonst zufällig
  const ordered = (stage) =>
    shuffle(cards.filter((card) => stageFor(card) === stage)).sort(
      (a, b) => (misses.get(b.id) || 0) - (misses.get(a.id) || 0),
    );
  const familiar = ordered(1);
  const fresh = ordered(0);
  const picked = familiar.splice(0, Math.ceil(size * FAMILIAR_SHARE));
  picked.push(...fresh.splice(0, size - picked.length));
  picked.push(...familiar.splice(0, size - picked.length));
  return shuffle(picked);
}

/**
 * Gültige Antworten: die eigene zuerst, dazu die von Karten mit derselben Frage (z. B. „Bank“ → bench, bank).
 * Groß-/Kleinschreibung zählt dabei immer: „Leben“ und „leben“ sind verschiedene Fragen, ebenso ℝ und R oder x² und x₂.
 */
function acceptedAnswers(card, field, cards) {
  const promptField = field === 'term' ? 'definition' : 'term';
  const key = (text) => normalizeAnswer(text, true, { compat: false });
  const prompt = key(card[promptField]);
  const twins = cards.filter((other) => other.id !== card.id && key(other[promptField]) === prompt);
  return [card[field], ...twins.map((other) => other[field])];
}

/** Weitere gültige Antworten neben der angezeigten, ohne doppelte. */
function otherAnswers(accepted, shown) {
  const seen = new Set([normalizeAnswer(shown)]);
  return accepted.filter((text) => {
    const key = normalizeAnswer(text);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/** Antwortmöglichkeiten: die richtige plus bis zu 3 andere – keine doppelten, keine ebenfalls gültigen. */
function buildOptions(card, field, cards, accepted = acceptedAnswers(card, field, cards)) {
  const seen = new Set(accepted.map((text) => normalizeAnswer(text)));
  const options = [{ text: card[field], correct: true }];
  for (const other of shuffle(cards)) {
    if (options.length === 4) break;
    const key = normalizeAnswer(other[field]);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    options.push({ text: other[field], correct: false });
  }
  return shuffle(options);
}

/** Schriftgröße passend zur Textlänge. */
function textSize(text) {
  const weight = text.length + (text.split('\n').length - 1) * 30;
  return weight <= 24 ? 'xl' : weight <= 70 ? 'l' : weight <= 180 ? 'm' : 's';
}

/** „5 Min.“, „1 Std. 5 Min.“ – Zahl und Einheit bleiben zusammen, umbrochen wird nur dazwischen. */
function formatDuration(ms) {
  const minutes = Math.round(ms / 60000);
  if (minutes < 1) return '<\u00A01\u00A0Min.';
  if (minutes < 60) return `${minutes}\u00A0Min.`;
  const rest = minutes % 60;
  return `${Math.floor(minutes / 60)}\u00A0Std.${rest ? ` ${rest}\u00A0Min.` : ''}`;
}

function shake(el) {
  el.classList.remove('learn-shake');
  void el.offsetWidth; // Animation neu starten
  el.classList.add('learn-shake');
}

const newSession = () => ({
  answers: 0,
  correct: 0,
  misses: new Map(),
  missedAt: new Map(), // Karte → Nummer der Antwort, mit der sie zuletzt falsch war
  activeMs: 0,
  lastActiveAt: Date.now(),
});

// ---------- Ansicht ----------

/** mode 'review': alles beherrscht → gleich „Wiederholen“ starten (Kachel auf der Set-Seite). */
export async function renderLearn(ctx, id, mode = 'learn') {
  const set = await api.get(id);
  if (!ctx.isCurrent()) return;

  // Nur vollständige Karten; Leerraum am Rand stört nur bei der Anzeige
  const cards = learnableCards(set).map((card) => ({
    ...card,
    term: card.term.trim(),
    definition: card.definition.trim(),
  }));
  document.title = `Lernen: ${set.title} · Lernfluss`;
  ctx.onCleanup(() => {
    document.title = 'Lernfluss';
  });
  if (cards.length < 2) {
    renderTooFew(ctx, set);
    return;
  }

  ctx.setFocusMode(true);

  const allTerms = cards.length === 2 ? 'beide Begriffe' : `alle ${cards.length} Begriffe`;
  const known = new Set((set.cards || []).map((card) => card.id));
  let progress = Object.fromEntries(
    Object.entries(isObject(set.progress) ? set.progress : {}).filter(([cardId]) => known.has(cardId)),
  );
  let settings = normalizeSettings(set.settings);
  let review = null; // „Wiederholen“: eigene Stufen nur für diese Sitzung – gespeichert wird davon nichts

  const stages = () => review ?? progress;
  const stage = (card) => stageOf(stages(), card.id);
  const counts = () => {
    const c = countStages(cards, stages());
    // Beim Wiederholen zählt nur, was schon wiederholt ist
    return review ? { ...c, fresh: c.total - c.mastered, familiar: 0 } : c;
  };

  let session = newSession();
  let roundNumber = 0;
  let round = null; // { number, queue: [{ card, retry, retryQueued }], index, results, before }
  let question = null; // { item, card, type, promptField, answerField, accepted, options }
  let feedback = null; // { correct, canOverride }
  let phase = 'start'; // 'start' | 'question' | 'feedback' | 'summary' | 'done'
  let phaseAt = 0;
  let timer = 0;
  let stopConfetti = () => {};

  const start = counts();
  ctx.app.innerHTML = `
    <div class="learn-view">
      <header class="learn-top">
        <a class="icon-btn learn-exit" href="${setUrl(set.id)}" title="Lernmodus beenden" aria-label="Lernmodus beenden">${icon('x', 22)}</a>
        <div class="learn-heading">
          <span class="learn-mode">${icon('learn', 18)}<span class="learn-mode-name">Lernen</span></span>
          <span class="learn-set-name">${esc(set.title)}</span>
        </div>
        <button class="icon-btn learn-options-btn" type="button" title="Optionen" aria-label="Optionen">${icon('sliders', 22)}</button>
      </header>
      <div class="learn-progress">
        ${segBar({ ...start, mastered: 0, familiar: 0 }, 'seg-bar-lg learn-bar')}
        <p class="learn-progress-text"></p>
        <p class="learn-save-error" role="alert" hidden></p>
      </div>
      <div class="learn-stage"></div>
      <div class="learn-continue">
        <div class="learn-continue-inner">
          <span class="learn-continue-hint">Drücke eine beliebige Taste, um fortzufahren</span>
          <button class="btn btn-primary btn-lg learn-continue-btn" type="button">Weiter</button>
        </div>
      </div>
    </div>`;

  const root = ctx.app.firstElementChild;
  const stageEl = $('.learn-stage', root);
  const bar = $('.learn-bar', root);
  const progressText = $('.learn-progress-text', root);
  const continueBar = $('.learn-continue', root);
  const modeName = $('.learn-mode-name', root);
  const saveError = $('.learn-save-error', root);

  // Klappt das Speichern nicht, bleibt der Hinweis stehen, bis es wieder klappt – unten am Rand verdeckte er Antworten.
  const saver = createSaver(set.id, {
    onFailure(err) {
      const text = `Fortschritt nicht gespeichert: ${err.message}`;
      // Schon weg (z. B. gleich nach der letzten Antwort „Zurück zum Set“): dann wie sonst als Meldung
      if (!ctx.isCurrent()) {
        toast(text, 'error');
        return;
      }
      if (!saveError.hidden && saveError.textContent === text) return; // nicht bei jeder Antwort neu vorlesen
      saveError.innerHTML = `${icon('alert', 16)}<span></span>`;
      saveError.lastChild.textContent = text;
      saveError.hidden = false;
    },
    onSuccess() {
      saveError.hidden = true;
    },
  });
  // Beim Verlassen (auch Neuladen/Schließen) nachholen, was nicht gespeichert wurde – klappt es wieder nicht, meldet es ein Toast
  const retrySave = () => saver.retry();
  addEventListener('pagehide', retrySave);
  ctx.onCleanup(() => {
    removeEventListener('pagehide', retrySave);
    retrySave();
  });

  $('.learn-options-btn', root).addEventListener('click', openOptions);
  $('.learn-continue-btn', root).addEventListener('click', () => advance());
  root.addEventListener('click', onRootClick);
  stageEl.addEventListener('click', onStageClick);
  stageEl.addEventListener('submit', (e) => {
    e.preventDefault();
    submitWritten();
  });
  document.addEventListener('keydown', onKeydown);
  ctx.onCleanup(() => {
    document.removeEventListener('keydown', onKeydown);
    clearTimeout(timer);
  });

  void bar.offsetWidth; // Balken beim Start sichtbar anwachsen lassen
  updateProgress();

  if (start.mastered < start.total) {
    if (mode === 'review') ctx.replaceHash(setUrl(set.id, 'learn')); // inzwischen gibt es wieder etwas zu lernen
    startRound();
  } else if (mode === 'review') {
    startReview();
  } else {
    showDone(false);
  }

  // ---------- Fortschritt ----------

  function updateProgress() {
    const c = counts();
    updateSegBar(bar, c);
    if (review) {
      bar.setAttribute('aria-label', `${c.mastered} von ${c.total} wiederholt`);
      progressText.innerHTML = `<span class="learn-count"><span class="dot dot-mastered"></span>${c.mastered} / ${c.total} wiederholt</span>`;
      return;
    }
    progressText.innerHTML = `
      <span class="learn-count"><span class="dot dot-familiar"></span>${c.familiar} vertraut</span>
      <span class="learn-count"><span class="dot dot-mastered"></span>${c.mastered} / ${c.total} beherrscht</span>`;
  }

  function saveProgress() {
    // Beim Wiederholen bleiben die gespeicherten Stufen, wie sie sind
    saver.save(review ? { lastStudied: Date.now() } : { progress: { ...progress }, lastStudied: Date.now() });
  }

  function setPhase(next) {
    phase = next;
    phaseAt = Date.now();
  }

  /** Lernzeit: Pausen zwischen zwei Antworten zählen höchstens IDLE_MS. */
  function countTime() {
    const now = Date.now();
    session.activeMs += Math.min(Math.max(0, now - session.lastActiveAt), IDLE_MS);
    session.lastActiveAt = now;
  }

  // ---------- Runden ----------

  function startRound(number = roundNumber + 1) {
    const picked = pickRoundCards(cards, stage, session.misses, settings.roundSize);
    if (!picked.length) {
      showDone(true);
      return;
    }
    roundNumber = number;
    round = {
      number,
      queue: picked.map((card) => ({ card, retry: false })),
      index: 0,
      results: new Map(),
      before: counts(),
    };
    showQuestion();
  }

  function makeQuestion(item) {
    const { card } = item;
    let answerField = settings.answerWith === 'both' ? pick(['definition', 'term']) : settings.answerWith;
    let promptField = answerField === 'term' ? 'definition' : 'term';
    let accepted = acceptedAnswers(card, answerField, cards);
    let type = questionType(stage(card), settings);
    let options = null;
    if (type === 'mc') {
      options = buildOptions(card, answerField, cards, accepted);
      if (options.length < 2) type = 'written'; // zu wenige verschiedene Antworten
    }
    // Lange Erklärungen nicht Wort für Wort abtippen: Schreiben fragt dann die kurze Seite ab
    if (type === 'written' && tooLongToType(card[answerField], card[promptField])) {
      [answerField, promptField] = [promptField, answerField];
      accepted = acceptedAnswers(card, answerField, cards);
    }
    return { item, card, type, promptField, answerField, accepted, options };
  }

  function position() {
    return `${round.index + 1} / ${round.queue.length}`;
  }

  function showQuestion() {
    question = makeQuestion(round.queue[round.index]);
    feedback = null;
    setPhase('question');
    const q = question;
    const prompt = q.card[q.promptField];
    stageEl.innerHTML = `
      <article class="learn-card learn-question">
        <div class="learn-q-head">
          <span class="learn-q-label">${q.promptField === 'term' ? 'Begriff' : 'Definition'}${q.item.retry ? `<span class="learn-chip">${icon('reset', 13)}Nochmal</span>` : ''}</span>
          <span class="learn-q-meta">Runde ${round.number} · <span class="learn-q-pos">${position()}</span></span>
        </div>
        <div class="learn-prompt learn-text-${textSize(prompt)}">${esc(prompt)}</div>
        <div class="learn-q-body">
          <div class="learn-q-bar">
            <p class="learn-instruction" role="status">${q.type === 'mc' ? 'Wähle die richtige Antwort' : 'Deine Antwort'}</p>
          </div>
          ${q.type === 'mc' ? optionsHtml(q.options) : writtenHtml()}
        </div>
      </article>`;
    window.scrollTo(0, 0);
    if (q.type === 'written') $('.learn-input', stageEl).focus();
  }

  function optionsHtml(options) {
    const long = options.some((option) => option.text.length > 90);
    return `
      <div class="learn-options${long ? ' learn-options-long' : ''}" role="group" aria-label="Antwortmöglichkeiten">
        ${options.map((option, i) => `<button class="learn-option" type="button" data-action="option" data-index="${i}" aria-keyshortcuts="${i + 1}"><span class="learn-option-key">${i + 1}</span><span class="learn-option-text">${esc(option.text)}</span></button>`).join('')}
      </div>
      <div class="learn-q-foot">
        <button class="link-btn learn-skip" type="button" data-action="dont-know">Weiß ich nicht</button>
      </div>`;
  }

  function writtenHtml() {
    return `
      <form class="learn-write" autocomplete="off" novalidate>
        <input class="input learn-input" type="text" name="answer" placeholder="Antwort eingeben" aria-label="Deine Antwort" autocomplete="off" autocorrect="off" autocapitalize="off" spellcheck="false" enterkeyhint="done">
        <div class="learn-write-actions">
          <button class="link-btn learn-skip" type="button" data-action="dont-know">Weiß ich nicht</button>
          <button class="btn btn-primary" type="submit">Antworten</button>
        </div>
      </form>`;
  }

  // ---------- Antworten ----------

  /** Eine Stufe höher (höchstens „Beherrscht“). */
  function promote(card) {
    stages()[card.id] = Math.min(stage(card) + 1, STAGE_MASTERED);
  }

  /**
   * Richtige Antwort: eine Stufe höher – außer bei einer Wiederholung oder wenn die Karte vor weniger als
   * RETRY_GAP anderen Antworten falsch war (die Lösung war eben noch zu sehen). Dann zählt erst die nächste.
   */
  function promoteIfEarned(item) {
    const { card } = item;
    const missedAt = session.missedAt.get(card.id);
    const justShown = missedAt !== undefined && session.answers - missedAt <= RETRY_GAP;
    session.missedAt.delete(card.id);
    if (item.retry || justShown) return false;
    promote(card);
    return true;
  }

  /** Bucht eine Antwort: Stufe, Statistik, Wiederholung, Speichern. true = Karte ist aufgestiegen. */
  function record(correct) {
    const item = round.queue[round.index];
    const { card } = item;
    const result = round.results.get(card.id) ?? { card, misses: 0 };
    round.results.set(card.id, result);
    session.answers++;
    countTime();
    let promoted = false;
    if (correct) {
      session.correct++;
      promoted = promoteIfEarned(item);
    } else {
      result.misses++;
      session.misses.set(card.id, (session.misses.get(card.id) || 0) + 1);
      item.prevMissAt = session.missedAt.get(card.id); // für „Ich hatte recht“
      session.missedAt.set(card.id, session.answers);
      // Später in der Runde einmal wiederholen, nie gleich danach – sonst kommt sie in der nächsten Runde
      if (!item.retry && round.queue.length - round.index - 1 >= RETRY_GAP) {
        round.queue.push({ card, retry: true });
        item.retryQueued = true;
      }
    }
    saveProgress();
    updateProgress();
    return promoted;
  }

  function chooseOption(index) {
    if (phase !== 'question' || question.type !== 'mc') return;
    const option = question.options[index];
    if (!option) return;
    const promoted = record(option.correct);
    revealOptions(index);
    showFeedback(option.correct, option.correct ? praise(promoted) : pick(ENCOURAGE));
  }

  function revealOptions(chosen) {
    $('.learn-question', stageEl).classList.add('is-answered');
    $('.learn-q-foot', stageEl).classList.add('is-hidden');
    $$('.learn-option', stageEl).forEach((button, i) => {
      const { correct } = question.options[i];
      button.disabled = true;
      if (correct || i === chosen) {
        button.classList.add(correct ? 'is-correct' : 'is-wrong');
        $('.learn-option-key', button).innerHTML = icon(correct ? 'check' : 'x', 16);
      } else {
        button.classList.add('is-dim');
      }
    });
  }

  function submitWritten() {
    if (phase !== 'question' || question.type !== 'written') return;
    const input = $('.learn-input', stageEl);
    if (!input.value.trim()) {
      shake(input);
      input.focus();
      return;
    }
    const { verdict, answer } = gradeAnswer(input.value, question.accepted, settings.caseSensitive);
    const correct = verdict === 'correct';
    const promoted = record(correct);
    showWrittenResult(input.value, verdict, answer);
    const message = correct
      ? praise(promoted)
      : verdict === 'almost'
        ? almostHint(input.value, answer, settings.caseSensitive)
        : pick(ENCOURAGE);
    showFeedback(correct, message, { canOverride: !correct });
  }

  function showWrittenResult(given, verdict, answer = question.accepted[0]) {
    const box = (kind, label, text, extra = '') => `
      <div class="learn-answer-block">
        <p class="learn-answer-label is-${kind}">${label}</p>
        <div class="learn-answer is-${kind}">${icon(kind === 'right' ? 'check' : 'x', 20)}<span class="learn-answer-text">${esc(text)}</span></div>${extra}
      </div>`;
    // Dieselbe Frage auf mehreren Karten: die anderen Antworten zählen auch
    const others = otherAnswers(question.accepted, answer);
    const also = others.length
      ? `<p class="learn-answer-also">Auch richtig: ${others.map((text) => `„${esc(text)}“`).join(', ')}</p>`
      : '';
    const showGiven = verdict === 'wrong' || verdict === 'almost';
    $('.learn-write', stageEl).outerHTML = `
      <div class="learn-answers">
        ${showGiven ? box('wrong', 'Deine Antwort', given.trim()) : ''}
        ${box('right', 'Richtige Antwort', answer, also)}
      </div>`;
    if (showGiven) {
      $('.learn-q-bar', stageEl).insertAdjacentHTML(
        'beforeend',
        `<button class="link-btn learn-override" type="button" data-action="override">${icon('check', 16)}Ich hatte recht</button>`,
      );
    }
  }

  function dontKnow() {
    if (phase !== 'question') return;
    record(false);
    if (question.type === 'mc') revealOptions(-1);
    else showWrittenResult('', 'skip');
    showFeedback(false, pick(DONT_KNOW));
  }

  function showFeedback(correct, message, { canOverride = false } = {}) {
    feedback = { correct, canOverride };
    setPhase('feedback');
    document.activeElement?.blur?.();
    const line = $('.learn-instruction', stageEl);
    line.textContent = message;
    line.classList.add(correct ? 'is-correct' : 'is-wrong');
    $('.learn-q-pos', stageEl).textContent = position(); // Wiederholung zählt mit
    if (correct) {
      timer = setTimeout(advance, ADVANCE_MS[question.type]);
    } else {
      showContinue(true);
      $('.learn-q-body', stageEl).scrollIntoView({ block: 'nearest' });
    }
  }

  /** „Ich hatte recht“: falsche Antwort nachträglich als richtig werten. */
  function overrideAnswer() {
    if (phase !== 'feedback' || !feedback.canOverride) return;
    const item = round.queue[round.index];
    const { card } = item;
    session.correct++;
    const misses = (session.misses.get(card.id) || 0) - 1;
    if (misses > 0) session.misses.set(card.id, misses);
    else session.misses.delete(card.id);
    const result = round.results.get(card.id);
    if (result) result.misses = Math.max(0, result.misses - 1);
    if (item.retryQueued) {
      const at = round.queue.findIndex((other, i) => i > round.index && other.retry && other.card === card);
      if (at !== -1) round.queue.splice(at, 1);
      item.retryQueued = false;
    }
    // Den Fehler zurücknehmen, dann zählt es wie eine richtige Antwort in diesem Moment
    if (item.prevMissAt === undefined) session.missedAt.delete(card.id);
    else session.missedAt.set(card.id, item.prevMissAt);
    promoteIfEarned(item);
    saveProgress();
    updateProgress();
    feedback = { correct: true, canOverride: false };
    advance();
  }

  /** Beim Ausblenden wird die Leiste erst nach dem Wegleiten unsichtbar (CSS) – bis dahin fängt sie Klicks ab. */
  function showContinue(on) {
    continueBar.classList.toggle('is-visible', on);
    root.classList.toggle('has-continue', on);
  }

  function advance() {
    if (phase !== 'feedback') return;
    clearTimeout(timer);
    showContinue(false);
    document.activeElement?.blur?.();
    round.index++;
    if (round.index < round.queue.length) showQuestion();
    else if (counts().mastered === cards.length) showDone(true);
    else showSummary();
  }

  // ---------- Zwischenstand und Abschluss ----------

  function showSummary() {
    setPhase('summary');
    question = null;
    const c = counts();
    const results = [...round.results.values()];
    const perfect = results.every((result) => !result.misses);
    const status = review
      ? `${c.mastered} von ${plural(c.total, 'Begriff', 'Begriffen')} wiederholt`
      : `${c.mastered} von ${plural(c.total, 'Begriff', 'Begriffen')} beherrscht\u00A0· ${c.familiar}\u00A0vertraut`;
    stageEl.innerHTML = `
      <section class="learn-summary" aria-labelledby="learn-summary-title">
        <div class="learn-summary-head">
          ${summaryRing(round.before)}
          <div class="learn-summary-intro">
            <p class="learn-eyebrow">Runde ${round.number} abgeschlossen</p>
            <h1 class="learn-summary-title" id="learn-summary-title">${perfect ? 'Perfekte Runde!' : pick(ROUND_TITLES)}</h1>
            <p class="learn-summary-text">${status}</p>
          </div>
        </div>
        <h2 class="learn-list-title">In dieser Runde</h2>
        <ul class="learn-results">
          ${results.map(({ card, misses }) => `
            <li class="learn-result">
              <span class="learn-result-icon ${misses ? 'is-wrong' : 'is-right'}">${icon(misses ? 'x' : 'check', 16)}<span class="visually-hidden">${misses ? 'Falsch beantwortet' : 'Richtig beantwortet'}</span></span>
              <span class="learn-result-term">${esc(card.term)}</span>
              <span class="learn-result-def">${esc(card.definition)}</span>
              ${review ? '' : stageBadge(stage(card))}
            </li>`).join('')}
        </ul>
        <div class="learn-summary-actions">
          <span class="learn-key-hint">Drücke <kbd>Enter</kbd></span>
          <button class="btn btn-primary btn-lg" type="button" data-action="next-round">Weiter lernen${icon('arrowRight', 18)}</button>
        </div>
      </section>`;
    window.scrollTo(0, 0);
    animateRing($('.ring', stageEl), c);
  }

  function ringText(c) {
    return `<span class="learn-ring-text">${formatPercent(percent(c.mastered, c.total))}<small>${review ? 'wiederholt' : 'beherrscht'}</small></span>`;
  }

  /** Ring (grün = beherrscht) mit orangem Bogen für „vertraut“ dahinter. */
  function summaryRing(c) {
    const html = ring(c.mastered / c.total, { size: 112, label: ringText(c) });
    const [, r] = html.match(/ r="([\d.]+)"/);
    const [, dash] = html.match(/stroke-dasharray="([\d.]+)"/);
    const reached = (c.mastered + c.familiar) / c.total;
    const arc = `<circle class="learn-ring-familiar${reached ? '' : ' is-empty'}" cx="50" cy="50" r="${r}" stroke-dasharray="${dash}" stroke-dashoffset="${(dash * (1 - reached)).toFixed(2)}"/>`;
    return html.replace('<circle class="ring-fill', `${arc}<circle class="ring-fill`);
  }

  /** Ring vom Stand vor der Runde auf den neuen Stand animieren. */
  function animateRing(el, c) {
    const fill = $('.ring-fill', el);
    const familiar = $('.learn-ring-familiar', el);
    void el.getBoundingClientRect(); // Startwerte übernehmen, dann animieren
    const dash = Number(fill.getAttribute('stroke-dasharray'));
    const offset = (n) => String(dash * (1 - n / c.total));
    fill.classList.toggle('is-empty', c.mastered === 0);
    fill.style.strokeDashoffset = offset(c.mastered);
    familiar.classList.toggle('is-empty', c.mastered + c.familiar === 0);
    familiar.style.strokeDashoffset = offset(c.mastered + c.familiar);
    $('.ring-label', el).innerHTML = ringText(c);
  }

  function showDone(afterLearning) {
    setPhase('done');
    question = null;
    const withStats = afterLearning && session.answers > 0;
    const tricky = [...session.misses.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 5)
      .map(([cardId, misses]) => ({ card: cards.find((card) => card.id === cardId), misses }))
      .filter((entry) => entry.card);
    const tile = (name, value, label) => `
      <div class="learn-stat">
        <span class="learn-stat-icon">${icon(name, 20)}</span>
        <span class="learn-stat-value">${esc(value)}</span>
        <span class="learn-stat-label">${label}</span>
      </div>`;
    const text = !withStats
      ? `Du beherrschst bereits ${allTerms}. Beim Wiederholen gehst du sie noch einmal durch – dein Fortschritt bleibt erhalten.`
      : review
        ? `Du hast ${allTerms} aus „${esc(set.title)}“ wiederholt.`
        : `Du beherrschst ${allTerms} aus „${esc(set.title)}“.`;
    // Nach dem Lernen ist „Zurück zum Set“ der Hauptweg, bei schon Beherrschtem „Wiederholen“
    const back = `<a class="btn ${withStats ? 'btn-primary' : 'btn-secondary'} btn-lg" href="${setUrl(set.id)}">Zurück zum Set</a>`;
    const again = `<button class="btn ${withStats ? 'btn-secondary' : 'btn-primary'} btn-lg" type="button" data-action="review">${icon('learn', 18)}Wiederholen</button>`;

    stageEl.innerHTML = `
      <section class="learn-done">
        <div class="learn-done-hero">
          <div class="learn-trophy">${icon('trophy', 46)}</div>
          <h1 class="learn-done-title">${withStats ? 'Geschafft!' : 'Alles beherrscht!'}</h1>
          <p class="learn-done-text">${text}</p>
        </div>
        ${withStats ? `
          <div class="learn-stats">
            ${tile('zap', String(session.answers), 'Antworten')}
            ${tile('target', formatPercent(percent(session.correct, session.answers)), 'Trefferquote')}
            ${tile('clock', formatDuration(session.activeMs), 'Lernzeit')}
          </div>` : ''}
        <div class="learn-done-actions">
          ${withStats ? again + back : back + again}
        </div>
        <button class="btn btn-ghost btn-sm learn-done-reset" type="button" data-action="restart" title="Fortschritt zurücksetzen und von vorn lernen">${icon('reset', 16)}Neu lernen</button>
        ${withStats && tricky.length ? `
          <div class="learn-tricky">
            <h2 class="learn-list-title">Diese Begriffe waren am kniffligsten</h2>
            <ul class="learn-results">
              ${tricky.map(({ card, misses }) => `
                <li class="learn-result learn-result-tricky">
                  <span class="learn-result-term">${esc(card.term)}</span>
                  <span class="learn-result-def">${esc(card.definition)}</span>
                  <span class="learn-miss">${misses}× falsch</span>
                </li>`).join('')}
            </ul>
          </div>` : ''}
      </section>`;
    window.scrollTo(0, 0);
    if (withStats) {
      stopConfetti = confetti();
      ctx.onCleanup(stopConfetti); // nicht über der nächsten Ansicht weiterregnen
    }
  }

  /** „Wiederholen“: alle Karten noch einmal abfragen – der gespeicherte Fortschritt bleibt unangetastet. */
  function startReview() {
    stopConfetti();
    // Alle auf „Vertraut“: jede Karte einmal richtig beantworten (mit beiden Fragetypen schriftlich)
    review = Object.fromEntries(cards.map((card) => [card.id, 1]));
    session = newSession();
    modeName.textContent = 'Wiederholen';
    updateProgress();
    startRound(1);
  }

  /** Alle Stufen auf „Neu“ und von vorn beginnen. */
  function restart() {
    stopConfetti();
    clearTimeout(timer);
    showContinue(false);
    review = null;
    progress = {};
    saver.save({ progress: {} });
    session = newSession();
    modeName.textContent = 'Lernen';
    updateProgress();
    startRound(1);
  }

  /** Zurücksetzen lässt sich nicht rückgängig machen – immer erst nachfragen. */
  function confirmReset() {
    return confirmDialog({
      title: 'Fortschritt zurücksetzen?',
      text: `${allTerms[0].toUpperCase()}${allTerms.slice(1)} beginnen wieder bei „Neu“. Das lässt sich nicht rückgängig machen.`,
      confirmLabel: 'Zurücksetzen',
      danger: true,
    });
  }

  async function resetAndRestart() {
    if ((await confirmReset()) && ctx.isCurrent()) restart();
  }

  // ---------- Eingaben ----------

  function onStageClick(e) {
    const el = e.target.closest('[data-action]');
    if (!el || el.disabled) return;
    const action = el.dataset.action;
    const elapsed = Date.now() - phaseAt;
    if (action === 'option' || action === 'dont-know') {
      // Zweiter Klick eines Doppelklicks/-tippens zum Weitergehen: beantwortet nicht die neue Frage
      if (elapsed < QUESTION_GUARD_MS) return;
      if (action === 'option') chooseOption(Number(el.dataset.index));
      else dontKnow();
    } else if (action === 'override') {
      overrideAnswer();
    } else if (elapsed >= GUARD_MS) {
      if (action === 'next-round' && phase === 'summary') startRound();
      else if (action === 'review' && phase === 'done') startReview();
      else if (action === 'restart' && phase === 'done') resetAndRestart();
    }
  }

  /** Nach einer richtigen Antwort: Klick irgendwohin geht sofort weiter. */
  function onRootClick(e) {
    if (phase !== 'feedback' || !feedback.correct || Date.now() - phaseAt < GUARD_MS) return;
    if (e.target.closest('a, button, input, select, textarea, label')) return;
    advance();
  }

  /** Die Leertaste blättert auf einer langen Seite erst bis nach unten, wie sonst im Browser; Shift + Leertaste blättert hoch. */
  const scrollsFirst = (e) => e.key === ' ' && (e.shiftKey || scrollY + innerHeight < document.documentElement.scrollHeight - 1);

  function onKeydown(e) {
    if (document.querySelector('dialog[open]')) return;
    if (e.repeat || e.isComposing || e.metaKey || e.ctrlKey || (e.altKey && e.key.startsWith('Arrow'))) return;
    if (MODIFIER_KEYS.has(e.key) || e.key === 'Tab') return;
    const control = e.target instanceof Element ? e.target.closest('a, button, input, select, textarea') : null;
    const activates = e.key === 'Enter' || e.key === ' ';
    // Fokussierter Button/Link löst selbst aus (Links nur mit Enter)
    if (control && (e.key === 'Enter' || (e.key === ' ' && control.tagName !== 'A'))) return;
    const elapsed = Date.now() - phaseAt;

    if (phase === 'question') {
      if (question.type === 'mc') {
        const index = Number(e.key) - 1;
        if (/^[1-4]$/.test(e.key) && index < question.options.length) {
          e.preventDefault();
          if (elapsed >= QUESTION_GUARD_MS) chooseOption(index);
        }
      } else if (!control && e.key.length === 1) {
        $('.learn-input', stageEl)?.focus(); // einfach lostippen
      }
    } else if (phase === 'feedback') {
      if (elapsed < GUARD_MS) return;
      e.preventDefault(); // Taste soll nicht in der nächsten Frage landen
      advance();
    } else if (phase === 'summary' && activates && !control) {
      if (scrollsFirst(e)) return;
      e.preventDefault();
      if (elapsed >= GUARD_MS) startRound();
    } else if (phase === 'done' && activates && !control) {
      if (scrollsFirst(e)) return;
      e.preventDefault();
      if (elapsed >= DONE_GUARD_MS) $('.learn-done-actions .btn-primary', stageEl)?.click();
    }
  }

  // ---------- Optionen ----------

  function openOptions() {
    if (document.querySelector('dialog[open]')) return;
    clearTimeout(timer); // automatisches Weitergehen pausieren
    let chosen = null;
    const dialog = openDialog(optionsDialogHtml(settings), {
      className: 'learn-options-dialog',
      onClose(value) {
        if (!ctx.isCurrent()) return;
        document.activeElement?.blur?.(); // sonst öffnet Enter die Optionen erneut
        if (value === 'reset') {
          applySettings(chosen);
          restart();
        } else if (value === 'apply' && applySettings(chosen) && phase === 'question') {
          showQuestion(); // dieselbe Karte mit den neuen Einstellungen – die Runde bleibt, wie sie ist
        } else {
          resume();
        }
      },
    });

    const form = $('form', dialog);
    const { mc, written } = form.elements;
    const syncTypes = () => {
      // Mindestens ein Fragetyp bleibt eingeschaltet
      mc.disabled = mc.checked && !written.checked;
      written.disabled = written.checked && !mc.checked;
      for (const box of [mc, written]) box.title = box.disabled ? 'Mindestens ein Fragetyp muss aktiv sein.' : '';
    };
    const read = () =>
      normalizeSettings({
        answerWith: form.elements.answerWith.value,
        mc: mc.checked,
        written: written.checked,
        roundSize: Number(form.elements.roundSize.value),
        caseSensitive: form.elements.caseSensitive.checked,
      });

    syncTypes();
    form.addEventListener('change', (e) => {
      if (e.target.name === 'answerWith') $('.learn-opt-answer-hint', form).textContent = ANSWER_HINTS[e.target.value];
      if (e.target === mc || e.target === written) syncTypes();
    });
    form.addEventListener('submit', () => {
      chosen = read();
    });
    $('.learn-opt-reset', form).addEventListener('click', async () => {
      const ok = await confirmReset();
      if (!ok || !ctx.isCurrent() || !dialog.open) return;
      chosen = read();
      dialog.close('reset');
    });
  }

  /** Speichert neue Einstellungen. true = aktuelle Frage neu stellen (die Rundengröße gilt ab der nächsten Runde). */
  function applySettings(next) {
    if (!next || Object.keys(next).every((key) => next[key] === settings[key])) return false;
    const changesQuestion = ['answerWith', 'mc', 'written'].some((key) => next[key] !== settings[key]);
    settings = next;
    set.settings = { ...(isObject(set.settings) ? set.settings : {}), ...next };
    saver.save({ settings: set.settings });
    return changesQuestion;
  }

  /** Nach dem Schließen des Dialogs dort weitermachen, wo man war. */
  function resume() {
    if (phase === 'question' && question.type === 'written') $('.learn-input', stageEl)?.focus();
    else if (phase === 'feedback' && feedback.correct) timer = setTimeout(advance, ADVANCE_MS[question.type]);
  }
}

// ---------- Hilfsansichten ----------

function optionsDialogHtml(s) {
  const radio = (value, label) =>
    `<label><input type="radio" name="answerWith" value="${value}"${s.answerWith === value ? ' checked' : ''}><span>${label}</span></label>`;
  const toggle = (name, label, sub, checked) => `
    <label class="learn-opt-row">
      <span class="learn-opt-text"><span class="learn-opt-name">${label}</span>${sub ? `<span class="learn-opt-sub">${sub}</span>` : ''}</span>
      <input class="switch" type="checkbox" name="${name}"${checked ? ' checked' : ''}>
    </label>`;
  return `
    <form method="dialog" class="modal-body learn-opts">
      <div class="modal-head">
        <h2 class="modal-title">Optionen</h2>
        <button class="icon-btn" type="button" data-close title="Schließen" aria-label="Schließen">${icon('x')}</button>
      </div>

      <div class="learn-opt-group" role="group" aria-labelledby="learn-opt-answer">
        <h3 class="learn-opt-title" id="learn-opt-answer">Antworten mit</h3>
        <div class="segmented">${radio('definition', 'Definition')}${radio('term', 'Begriff')}${radio('both', 'Beidem')}</div>
        <p class="learn-opt-hint learn-opt-answer-hint">${ANSWER_HINTS[s.answerWith]}</p>
      </div>

      <div class="learn-opt-group" role="group" aria-labelledby="learn-opt-types">
        <h3 class="learn-opt-title" id="learn-opt-types">Fragetypen</h3>
        ${toggle('mc', 'Multiple Choice', 'Wähle aus bis zu vier Antworten.', s.mc)}
        ${toggle('written', 'Schreiben', 'Tippe die Antwort selbst ein.', s.written)}
        <p class="learn-opt-hint">Mit beiden aktiv: erst Multiple Choice, dann selbst schreiben. Ist eine Antwort über ${LONG_ANSWER} Zeichen lang und die andere Seite höchstens halb so lang, schreibst du die kürzere.</p>
      </div>

      <div class="learn-opt-group" role="group" aria-labelledby="learn-opt-more">
        <h3 class="learn-opt-title" id="learn-opt-more">Allgemein</h3>
        <label class="learn-opt-row">
          <span class="learn-opt-text"><span class="learn-opt-name">Begriffe pro Runde</span><span class="learn-opt-sub">Gilt ab der nächsten Runde.</span></span>
          <select class="select" name="roundSize">${ROUND_SIZES.map((n) => `<option value="${n}"${n === s.roundSize ? ' selected' : ''}>${n}</option>`).join('')}</select>
        </label>
        ${toggle('caseSensitive', 'Groß-/Kleinschreibung beachten', 'Gilt für geschriebene Antworten.', s.caseSensitive)}
      </div>

      <div class="learn-opt-danger">
        <button class="btn btn-sm btn-ghost btn-ghost-danger learn-opt-reset" type="button">${icon('reset', 16)}Fortschritt zurücksetzen</button>
      </div>

      <div class="modal-actions">
        <button class="btn btn-ghost" type="button" data-close>Abbrechen</button>
        <button class="btn btn-primary" value="apply">Übernehmen</button>
      </div>
    </form>`;
}

function renderTooFew(ctx, set) {
  ctx.app.innerHTML = `
    <section class="page page-narrow">
      <a class="back-link" href="${setUrl(set.id)}">${icon('arrowLeft', 18)}Zurück zum Set</a>
      <div class="empty-state">
        <div class="empty-icon">${icon('learn', 30)}</div>
        <h1 class="page-title">Noch nicht genug Karten</h1>
        <p>Zum Lernen brauchst du mindestens 2 vollständige Karten – jeweils mit Begriff und Definition. Ergänze dein Lernset und leg dann los.</p>
        <a class="btn btn-primary btn-lg" href="${setUrl(set.id, 'edit')}">${icon('edit', 18)}Karten hinzufügen</a>
      </div>
    </section>`;
}
